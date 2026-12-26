-- Rollup audit (ADR-020): same output, set-based, and correct against the engine's rules.
-- Speed: one pass (days pivoted to one row each, joined to periods, grouped) instead of a
--   correlated subquery per field per period; five years of synthetic data went from ~22 s to
--   well under a second (scripts/db/coach-rollups.test.sql documents the shape, not the timing).
-- Tiers: 26 finished weeks, the last 24+ finished months (from a quarter start), then finished quarters before that
--   (a 5-year history is 62 rows, not 86). Any period is one /api/analysis/days call from the raw days.
-- Rules:
-- 1. Lift stats (best e1RM, top set, change) skip exposures flagged not_comparable, like v7 and the
--    engine; those sessions and sets still count as training (not_comparable_sessions).
-- 2. A lift's change vs its previous session counts only if that session was within 21 days, so a
--    drop after a long break isn't read as a short-night effect.
-- 3. Training vs rest days use every logged session (before day one too).
-- 4. coach_days matches coach.daily field for field: logged kcal/protein even on an incomplete day
--    (food_counted = false; null = nothing logged); averages in coach_rollups use counted days only.
create or replace function public.coach_rollups(p_through date default null)
returns jsonb language sql stable set search_path = '' as $$
with t0 as (select coalesce(p_through, public.local_today() - 1) as through, public.day_one() as d1),
-- months cover at least the last 24, starting on a quarter boundary so months and quarters meet with no gap
t as (select t0.*, date_trunc('quarter', date_trunc('month', t0.through) - interval '23 months')::date as mstart from t0),
g as (select (select sleep_target_hr from public.coach_goals limit 1) as sleep_t, (select protein_target_g from public.coach_goals limit 1) as prot_t),
m as (
  select mc.day,
         max(mc.value) filter (where mc.metric = 'weight_body_mass') as w,
         max(mc.value) filter (where mc.metric = 'resting_heart_rate') as rhr,
         max(mc.value) filter (where mc.metric = 'dietary_energy') as kcal,
         max(mc.value) filter (where mc.metric = 'protein') as prot,
         max(mc.value) filter (where mc.metric = 'step_count') as steps
    from public.metrics_counted mc, t
   where mc.metric in ('weight_body_mass', 'resting_heart_rate', 'dietary_energy', 'protein', 'step_count') and mc.day <= t.through
   group by mc.day
),
sl as (
  select s.day, s.total_sleep_hr as hrs,
         case when s.sleep_start is null then null else
           (extract(hour from s.sleep_start at time zone 'America/New_York') * 60 + extract(minute from s.sleep_start at time zone 'America/New_York'))::int end as bed_raw
    from public.sleep_sessions s, t
   where s.day <= t.through and s.total_sleep_hr > 0 and not public.flag_excludes_metric(s.day, 'sleep_total_hr')
),
sl2 as (select day, hrs, case when bed_raw is null then null when bed_raw < 720 then bed_raw + 1440 else bed_raw end as bed from sl),
train_days as (select distinct s.day from public.workout_sessions s, t where s.day <= t.through),
dd as (
  select coalesce(m.day, sl2.day) as day, m.w, m.rhr, m.kcal, m.prot, m.steps, sl2.hrs, sl2.bed,
         exists (select 1 from train_days td where td.day = coalesce(m.day, sl2.day)) as trained
    from m full join sl2 on sl2.day = m.day
),
ws as (
  select w.session_id, w.day, w.exercise, w.weight, w.reps, w.e1rm, w.rir, w.rest_min,
         public.flag_not_comparable(w.session_id, w.exercise) as nc
    from public.workout_set_metrics w, t
   where w.day <= t.through and w.day >= t.d1 and not w.is_warmup
     and not public.flag_excludes_set(w.session_id, w.exercise, w.set_no, w.is_warmup)
),
ss as (select s.session_id, s.day, s.duration_min from public.workout_sessions s, t where s.day <= t.through and s.day >= t.d1),
ls0 as (
  select x.*, lag(x.best) over w as prev_best, lag(x.day) over w as prev_day
    from (select session_id, day, exercise, max(e1rm) as best,
                 (array_agg(weight::text || ' x ' || reps::text order by e1rm desc, weight desc, reps desc))[1] as top
            from ws where not nc group by session_id, day, exercise) x
  window w as (partition by x.exercise order by x.day, x.session_id)
),
ls as (select l.*, case when l.prev_day >= l.day - 21 then round((l.best / nullif(l.prev_best, 0) - 1) * 100, 1) end as chg_pct from ls0 l),
sess_chg as (
  select l.session_id, l.day, avg(l.chg_pct) as chg, (select hrs from sl2 where sl2.day = l.day) as night
    from ls l where l.chg_pct is not null group by l.session_id, l.day
),
first_day as (
  select least(coalesce((select min(day) from m), t.through), coalesce((select min(day) from sl2), t.through),
               coalesce((select min(day) from public.workout_sessions), t.through)) as f from t
),
periods as (
  select 'week' as kind, w::date as p_from, (w + interval '6 days')::date as p_to
    from t, generate_series(date_trunc('week', t.through - 26 * 7), date_trunc('week', t.through), interval '1 week') w
  union all
  select 'month', mo::date, (mo + interval '1 month' - interval '1 day')::date
    from t, generate_series(t.mstart, date_trunc('month', t.through), interval '1 month') mo
  union all
  select 'quarter', q::date, (q + interval '3 months' - interval '1 day')::date
    from t, first_day, generate_series(date_trunc('quarter', first_day.f), date_trunc('quarter', t.through), interval '3 months') q
),
-- a quarter only for what the months don't cover; every period must be finished
done as (
  select p.* from periods p, t
   where p.p_to <= t.through
     and (p.kind <> 'quarter' or p.p_to < t.mstart)
),
body as (
  select p.kind, p.p_from, count(d.hrs) as nights, round(avg(d.hrs), 2) as sleep_avg, round(min(d.hrs), 2) as sleep_min,
         round(max(d.hrs), 2) as sleep_max, round(stddev_samp(d.hrs), 2) as sleep_sd,
         case when (select sleep_t from g) is not null then count(*) filter (where d.hrs >= (select sleep_t from g)) end as nights_at_target,
         percentile_cont(0.5) within group (order by d.bed) as bed_med, max(d.bed) as bed_max, round(stddev_samp(d.bed)) as bed_sd,
         round(avg(d.rhr), 1) as rhr_avg, round(min(d.rhr)) as rhr_min, round(max(d.rhr)) as rhr_max,
         count(d.w) as weigh_ins, round(avg(d.w), 1) as w_avg,
         round((array_agg(d.w order by d.day) filter (where d.w is not null))[1], 1) as w_first,
         round((array_agg(d.w order by d.day desc) filter (where d.w is not null))[1], 1) as w_last,
         case when count(d.w) >= 3 then round((regr_slope(d.w, (d.day - p.p_from)::numeric) * 7)::numeric, 2) end as w_slope,
         count(d.kcal) as food_days, round(avg(d.kcal)) as kcal_avg, round(min(d.kcal)) as kcal_min, round(max(d.kcal)) as kcal_max,
         round(stddev_samp(d.kcal)) as kcal_sd,
         round(avg(d.kcal) filter (where d.trained)) as kcal_train, round(avg(d.kcal) filter (where not d.trained)) as kcal_rest,
         round(avg(d.kcal) filter (where extract(isodow from d.day) >= 6)) as kcal_wkend, round(avg(d.kcal) filter (where extract(isodow from d.day) < 6)) as kcal_wkday,
         round(avg(d.prot)) as prot_avg, round(min(d.prot)) as prot_min,
         case when (select prot_t from g) is not null then count(*) filter (where d.prot >= (select prot_t from g)) end as prot_at_target,
         round(avg(d.prot) filter (where d.trained)) as prot_train, round(avg(d.prot) filter (where not d.trained)) as prot_rest,
         round(avg(d.steps)) as steps_avg, round(min(d.steps)) as steps_min, round(max(d.steps)) as steps_max
    from done p left join dd d on d.day between p.p_from and p.p_to
   group by p.kind, p.p_from
),
train as (
  select p.kind, p.p_from, count(*) as sessions, round(avg(s.duration_min)) as session_min
    from done p join ss s on s.day between p.p_from and p.p_to group by p.kind, p.p_from
),
sets as (
  select p.kind, p.p_from, count(*) as working_sets, round(avg(w.rir), 1) as rir, round(avg(w.rest_min), 1) as rest
    from done p join ws w on w.day between p.p_from and p.p_to group by p.kind, p.p_from
),
lift_a as (
  select p.kind, p.p_from, w.exercise, count(distinct w.session_id) as n, count(*) as sets,
         count(distinct w.session_id) filter (where w.nc) as nc, round(avg(w.rir), 1) as rir
    from done p join ws w on w.day between p.p_from and p.p_to group by p.kind, p.p_from, w.exercise
),
lift_b as (
  select p.kind, p.p_from, l.exercise, max(l.best) as best, (array_agg(l.top order by l.best desc, l.day desc, l.session_id))[1] as top, round(avg(l.chg_pct), 1) as chg
    from done p join ls l on l.day between p.p_from and p.p_to group by p.kind, p.p_from, l.exercise
),
lifts as (
  select a.kind, a.p_from, jsonb_object_agg(a.exercise, jsonb_strip_nulls(jsonb_build_object(
           'sessions', a.n, 'sets', a.sets, 'not_comparable_sessions', nullif(a.nc, 0),
           'best_e1rm', b.best, 'top_set', b.top, 'avg_rir', a.rir, 'avg_change_pct', b.chg))) as lifts
    from lift_a a left join lift_b b on b.kind = a.kind and b.p_from = a.p_from and b.exercise = a.exercise
   group by a.kind, a.p_from
),
nights_perf as (
  select p.kind, p.p_from,
         count(*) filter (where c.night < 7) as short_n, round(avg(c.chg) filter (where c.night < 7), 1) as short_chg,
         count(*) filter (where c.night >= 7) as ok_n, round(avg(c.chg) filter (where c.night >= 7), 1) as ok_chg
    from done p join sess_chg c on c.day between p.p_from and p.p_to group by p.kind, p.p_from
),
agg as (
  select p.kind, p.p_from,
    jsonb_strip_nulls(jsonb_build_object(
      'from', p.p_from, 'to', p.p_to,
      'before_day_one', case when p.p_to < t.d1 then true when p.p_from < t.d1 then null else false end,
      'partly_before_day_one', case when p.p_from < t.d1 and p.p_to >= t.d1 then true end,
      'nights', b.nights, 'sleep_avg_h', b.sleep_avg, 'sleep_min_h', b.sleep_min, 'sleep_max_h', b.sleep_max, 'sleep_sd_h', b.sleep_sd,
      'nights_at_target', b.nights_at_target,
      'bedtime_median', case when b.bed_med is not null then to_char(make_interval(mins => b.bed_med::int % 1440), 'HH24:MI') end,
      'bedtime_latest', case when b.bed_max is not null then to_char(make_interval(mins => b.bed_max % 1440), 'HH24:MI') end,
      'bedtime_sd_min', b.bed_sd,
      'rhr_avg', b.rhr_avg, 'rhr_min', b.rhr_min, 'rhr_max', b.rhr_max,
      'weigh_ins', b.weigh_ins, 'weight_avg_lb', b.w_avg, 'weight_first_lb', b.w_first, 'weight_last_lb', b.w_last, 'weight_slope_lb_wk', b.w_slope,
      'food_days', b.food_days, 'kcal_avg', b.kcal_avg, 'kcal_min', b.kcal_min, 'kcal_max', b.kcal_max, 'kcal_sd', b.kcal_sd,
      'kcal_training_days_avg', b.kcal_train, 'kcal_rest_days_avg', b.kcal_rest, 'kcal_weekend_avg', b.kcal_wkend, 'kcal_weekday_avg', b.kcal_wkday,
      'protein_avg_g', b.prot_avg, 'protein_min_g', b.prot_min, 'protein_days_at_target', b.prot_at_target,
      'protein_training_days_avg_g', b.prot_train, 'protein_rest_days_avg_g', b.prot_rest,
      'steps_avg', b.steps_avg, 'steps_min', b.steps_min, 'steps_max', b.steps_max,
      'sessions', coalesce(tr.sessions, 0), 'session_min_avg', tr.session_min,
      'working_sets', coalesce(st.working_sets, 0), 'avg_rir', st.rir, 'avg_rest_min', st.rest,
      'lifts', l.lifts,
      'after_short_nights', case when np.short_n > 0 then jsonb_build_object('sessions', np.short_n, 'avg_e1rm_change_pct', np.short_chg) end,
      'after_7h_nights', case when np.ok_n > 0 then jsonb_build_object('sessions', np.ok_n, 'avg_e1rm_change_pct', np.ok_chg) end
    )) as row,
    (b.nights > 0 or b.weigh_ins > 0 or b.food_days > 0 or coalesce(tr.sessions, 0) > 0 or b.rhr_avg is not null or b.steps_avg is not null) as has_data
  from done p cross join t
  join body b on b.kind = p.kind and b.p_from = p.p_from
  left join train tr on tr.kind = p.kind and tr.p_from = p.p_from
  left join sets st on st.kind = p.kind and st.p_from = p.p_from
  left join lifts l on l.kind = p.kind and l.p_from = p.p_from
  left join nights_perf np on np.kind = p.kind and np.p_from = p.p_from
),
kept as (select * from agg where has_data)
select jsonb_build_object(
  'weeks', coalesce((select jsonb_agg(row order by p_from) from (select * from kept where kind = 'week' order by p_from desc limit 26) w), '[]'::jsonb),
  'months', coalesce((select jsonb_agg(row order by p_from) from kept where kind = 'month'), '[]'::jsonb),
  'quarters', coalesce((select jsonb_agg(row order by p_from) from kept where kind = 'quarter'), '[]'::jsonb)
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
    -- exactly like coach.daily: vitals, weight, steps and caffeine as counted; kcal and protein as logged
    -- (food_counted says whether the day counts; null = no food logged at all)
    m as (select mc.day, mc.metric, mc.value from public.metrics_counted mc where mc.day between p_from and p_to
           and mc.metric in ('weight_body_mass', 'resting_heart_rate', 'step_count', 'caffeine')
          union all
          select dm.day, dm.metric, dm.value from public.daily_metrics dm where dm.day between p_from and p_to
           and dm.metric in ('dietary_energy', 'protein') and not dm.is_outlier and not public.flag_excludes_metric(dm.day, dm.metric)),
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
      'food_counted', case when exists (select 1 from m where m.day = days.day and metric in ('dietary_energy', 'protein'))
                        then (select status = 'complete' from st where st.day = days.day) end,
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
