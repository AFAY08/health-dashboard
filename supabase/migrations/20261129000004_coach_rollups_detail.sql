-- Rollups as useful as the raw days (ADR-020, amended):
-- 1. coach_rollups v2: each period also carries spread (min/max/SD), hit rates against the
--    owner's targets, the weight slope, intake on training vs rest days and weekdays vs weekends,
--    per-lift detail, and the sleep -> performance link (each lift's e1RM change vs its previous
--    session, after nights under 7 h vs 7 h+). Averages alone would hide all of these.
-- 2. coach_days(from, to): the full day-by-day rows for any past range (max 92 days), the same
--    shape as coach.daily, so the coach can drill into a week or month that looks interesting.
create or replace function public.coach_rollups(p_through date default null)
returns jsonb language sql stable set search_path = '' as $$
with t as (select coalesce(p_through, public.local_today() - 1) as through, public.day_one() as d1),
g as (select (select sleep_target_hr from public.coach_goals limit 1) as sleep_t, (select protein_target_g from public.coach_goals limit 1) as prot_t),
m as (
  select mc.day, mc.metric, mc.value from public.metrics_counted mc, t
   where mc.metric in ('weight_body_mass', 'resting_heart_rate', 'dietary_energy', 'protein', 'step_count') and mc.day <= t.through
),
sl as (
  select s.day, s.total_sleep_hr as hrs,
         case when s.sleep_start is null then null else
           (extract(hour from s.sleep_start at time zone 'America/New_York') * 60 + extract(minute from s.sleep_start at time zone 'America/New_York'))::int end as bed_raw
    from public.sleep_sessions s, t
   where s.day <= t.through and s.total_sleep_hr > 0 and not public.flag_excludes_metric(s.day, 'sleep_total_hr')
),
sl2 as (select day, hrs, case when bed_raw is null then null when bed_raw < 720 then bed_raw + 1440 else bed_raw end as bed from sl),
ws as (
  select w.session_id, w.day, w.exercise, w.weight, w.reps, w.e1rm, w.rir, w.rest_min
    from public.workout_set_metrics w, t
   where w.day <= t.through and w.day >= t.d1 and not w.is_warmup
     and not public.flag_excludes_set(w.session_id, w.exercise, w.set_no, w.is_warmup)
),
ss as (select s.session_id, s.day, s.duration_min from public.workout_sessions s, t where s.day <= t.through and s.day >= t.d1),
-- one row per lift per session; change vs that lift's previous session (robust to progression)
ls as (
  select x.*, round((x.best / nullif(lag(x.best) over (partition by x.exercise order by x.day, x.session_id), 0) - 1) * 100, 1) as chg_pct
    from (select session_id, day, exercise, max(e1rm) as best, count(*) as sets, avg(rir) as rir,
                 (array_agg(weight::text || ' x ' || reps::text order by e1rm desc))[1] as top
            from ws group by session_id, day, exercise) x
),
sess_chg as (
  select l.session_id, l.day, avg(l.chg_pct) as chg, (select hrs from sl2 where sl2.day = l.day) as night
    from ls l where l.chg_pct is not null group by l.session_id, l.day
),
periods as (
  select 'week' as kind, w::date as p_from, (w + interval '6 days')::date as p_to
    from t, generate_series(date_trunc('week', t.through - 26 * 7), date_trunc('week', t.through), interval '1 week') w
  union all
  select 'month', mo::date, (mo + interval '1 month' - interval '1 day')::date
    from t, generate_series(
      date_trunc('month', least(
        coalesce((select min(day) from public.daily_metrics), t.through),
        coalesce((select min(day) from public.sleep_sessions), t.through),
        coalesce((select min(day) from public.workout_sessions), t.through))),
      date_trunc('month', t.through), interval '1 month') mo
),
done as (select p.* from periods p, t where p.p_to <= t.through),
agg as (
  select d.kind, d.p_from, d.p_to,
    jsonb_strip_nulls(jsonb_build_object(
      'from', d.p_from, 'to', d.p_to,
      'before_day_one', case when d.p_to < (select d1 from t) then true when d.p_from < (select d1 from t) then null else false end,
      'partly_before_day_one', case when d.p_from < (select d1 from t) and d.p_to >= (select d1 from t) then true end,
      -- sleep
      'nights', (select count(*) from sl2 where day between d.p_from and d.p_to),
      'sleep_avg_h', (select round(avg(hrs), 2) from sl2 where day between d.p_from and d.p_to),
      'sleep_min_h', (select round(min(hrs), 2) from sl2 where day between d.p_from and d.p_to),
      'sleep_max_h', (select round(max(hrs), 2) from sl2 where day between d.p_from and d.p_to),
      'sleep_sd_h', (select round(stddev_samp(hrs), 2) from sl2 where day between d.p_from and d.p_to),
      'nights_at_target', (select count(*) filter (where hrs >= g.sleep_t) from sl2, g where day between d.p_from and d.p_to and g.sleep_t is not null),
      'bedtime_median', (select to_char(make_interval(mins => (percentile_cont(0.5) within group (order by bed))::int % 1440), 'HH24:MI')
                           from sl2 where day between d.p_from and d.p_to and bed is not null),
      'bedtime_latest', (select to_char(make_interval(mins => max(bed) % 1440), 'HH24:MI') from sl2 where day between d.p_from and d.p_to),
      'bedtime_sd_min', (select round(stddev_samp(bed)) from sl2 where day between d.p_from and d.p_to),
      -- vitals and body
      'rhr_avg', (select round(avg(value), 1) from m where metric = 'resting_heart_rate' and day between d.p_from and d.p_to),
      'rhr_min', (select round(min(value)) from m where metric = 'resting_heart_rate' and day between d.p_from and d.p_to),
      'rhr_max', (select round(max(value)) from m where metric = 'resting_heart_rate' and day between d.p_from and d.p_to),
      'weigh_ins', (select count(*) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to),
      'weight_avg_lb', (select round(avg(value), 1) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to),
      'weight_first_lb', (select round(value, 1) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to order by day limit 1),
      'weight_last_lb', (select round(value, 1) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to order by day desc limit 1),
      'weight_slope_lb_wk', (select case when count(*) >= 3 then round((regr_slope(value, (day - d.p_from)::numeric) * 7)::numeric, 2) end
                               from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to),
      -- food (counted days only)
      'food_days', (select count(*) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'kcal_avg', (select round(avg(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'kcal_min', (select round(min(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'kcal_max', (select round(max(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'kcal_sd', (select round(stddev_samp(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'kcal_training_days_avg', (select round(avg(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to and day in (select day from ss)),
      'kcal_rest_days_avg', (select round(avg(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to and day not in (select day from ss)),
      'kcal_weekend_avg', (select round(avg(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to and extract(isodow from day) >= 6),
      'kcal_weekday_avg', (select round(avg(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to and extract(isodow from day) < 6),
      'protein_avg_g', (select round(avg(value)) from m where metric = 'protein' and day between d.p_from and d.p_to),
      'protein_min_g', (select round(min(value)) from m where metric = 'protein' and day between d.p_from and d.p_to),
      'protein_days_at_target', (select count(*) filter (where value >= g.prot_t) from m, g where metric = 'protein' and day between d.p_from and d.p_to and g.prot_t is not null),
      'protein_training_days_avg_g', (select round(avg(value)) from m where metric = 'protein' and day between d.p_from and d.p_to and day in (select day from ss)),
      'protein_rest_days_avg_g', (select round(avg(value)) from m where metric = 'protein' and day between d.p_from and d.p_to and day not in (select day from ss)),
      -- activity
      'steps_avg', (select round(avg(value)) from m where metric = 'step_count' and day between d.p_from and d.p_to),
      'steps_min', (select round(min(value)) from m where metric = 'step_count' and day between d.p_from and d.p_to),
      'steps_max', (select round(max(value)) from m where metric = 'step_count' and day between d.p_from and d.p_to),
      -- training
      'sessions', (select count(*) from ss where day between d.p_from and d.p_to),
      'session_min_avg', (select round(avg(duration_min)) from ss where day between d.p_from and d.p_to),
      'working_sets', (select count(*) from ws where day between d.p_from and d.p_to),
      'avg_rir', (select round(avg(rir), 1) from ws where day between d.p_from and d.p_to),
      'avg_rest_min', (select round(avg(rest_min), 1) from ws where day between d.p_from and d.p_to),
      'lifts', (select jsonb_object_agg(exercise, jsonb_strip_nulls(jsonb_build_object(
                  'sessions', n, 'sets', sets, 'best_e1rm', best, 'top_set', top, 'avg_rir', rir, 'avg_change_pct', chg)))
                  from (select exercise, count(*) as n, sum(sets) as sets, max(best) as best,
                               (array_agg(top order by best desc))[1] as top, round(avg(rir), 1) as rir, round(avg(chg_pct), 1) as chg
                          from ls where day between d.p_from and d.p_to group by exercise) x),
      -- the night before vs the session: avg e1RM change vs each lift's previous session
      'after_short_nights', (select jsonb_build_object('sessions', count(*), 'avg_e1rm_change_pct', round(avg(chg), 1))
                               from sess_chg where day between d.p_from and d.p_to and night < 7 having count(*) > 0),
      'after_7h_nights', (select jsonb_build_object('sessions', count(*), 'avg_e1rm_change_pct', round(avg(chg), 1))
                            from sess_chg where day between d.p_from and d.p_to and night >= 7 having count(*) > 0)
    )) as row
  from done d
),
kept as (
  select * from agg
   where (row->>'nights')::int > 0 or (row->>'weigh_ins')::int > 0 or (row->>'food_days')::int > 0
      or (row->>'sessions')::int > 0 or row ? 'rhr_avg' or row ? 'steps_avg'
)
select jsonb_build_object(
  'weeks', coalesce((select jsonb_agg(row order by p_from) from (select * from kept where kind = 'week' order by p_from desc limit 26) w), '[]'::jsonb),
  'months', coalesce((select jsonb_agg(row order by p_from) from kept where kind = 'month'), '[]'::jsonb)
);
$$;
revoke execute on function public.coach_rollups(date) from public, anon, authenticated;

-- The day-by-day rows for a past range: what a rollup summarizes, for drilling in.
create or replace function public.coach_days(p_from date, p_to date)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_to < p_from then raise exception 'from and to are required, from <= to'; end if;
  if p_to - p_from > 91 then raise exception 'at most 92 days per request'; end if;
  return (
    with d1 as (select public.day_one() as d1),
    days as (select dd::date as day from generate_series(p_from, p_to, interval '1 day') dd),
    m as (select mc.day, mc.metric, mc.value from public.metrics_counted mc where mc.day between p_from and p_to
           and mc.metric in ('weight_body_mass', 'resting_heart_rate', 'dietary_energy', 'protein', 'step_count', 'caffeine')),
    st as (select day, status from public.day_status where day between p_from and p_to),
    sl as (select s.day, s.total_sleep_hr, s.sleep_start from public.sleep_sessions s
            where s.day between p_from and p_to and s.total_sleep_hr > 0 and not public.flag_excludes_metric(s.day, 'sleep_total_hr')),
    ws as (select w.session_id, w.day, w.exercise, w.exercise_order, w.set_no, w.weight, w.reps, w.rir, w.rest_min, w.e1rm
             from public.workout_set_metrics w, d1
            where w.day between p_from and p_to and w.day >= d1.d1 and not w.is_warmup
              and not public.flag_excludes_set(w.session_id, w.exercise, w.set_no, w.is_warmup))
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'day', days.day,
      'day_no', case when days.day >= (select d1 from d1) then days.day - (select d1 from d1) + 1 end,
      'sleep_h', (select round(total_sleep_hr, 1) from sl where sl.day = days.day),
      'bedtime', (select to_char(sleep_start at time zone 'America/New_York', 'HH24:MI') from sl where sl.day = days.day),
      'rhr', (select value from m where m.day = days.day and metric = 'resting_heart_rate'),
      'weight_lb', (select round(value, 1) from m where m.day = days.day and metric = 'weight_body_mass'),
      'kcal', (select round(value) from m where m.day = days.day and metric = 'dietary_energy'),
      'protein_g', (select round(value) from m where m.day = days.day and metric = 'protein'),
      'food_counted', (select status = 'complete' from st where st.day = days.day),
      'steps', (select round(value) from m where m.day = days.day and metric = 'step_count'),
      'caffeine_mg', (select round(value) from m where m.day = days.day and metric = 'caffeine'),
      'sessions', (select jsonb_agg(jsonb_build_object('session_id', s.session_id, 'day_name', s.day_name, 'duration_min', s.duration_min,
                     'lifts', (select jsonb_agg(jsonb_build_object('exercise', x.exercise, 'sets', x.sets) order by x.ord)
                                 from (select exercise, min(exercise_order) as ord,
                                              jsonb_agg(jsonb_strip_nulls(jsonb_build_object('w', weight, 'r', reps, 'rir', rir, 'rest', rest_min)) order by set_no) as sets
                                         from ws where ws.session_id = s.session_id group by exercise) x)))
                     from public.workout_sessions s where s.day = days.day and s.day >= (select d1 from d1))
    )) order by days.day), '[]'::jsonb) from days
  );
end;
$$;
revoke execute on function public.coach_days(date, date) from public, anon, authenticated;
