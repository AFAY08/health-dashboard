-- The coach reads all past data without reading every day (ADR-020): one summary row per finished
-- week (last 26) and per finished month (all), computed here on every run so corrections, excluded
-- readings and incomplete food days flow into history. Days come from metrics_counted (outliers,
-- excluded metrics and incomplete food logs already dropped), sleep from sleep_sessions (minus
-- excluded nights), training from working sets (minus excluded sets).
create or replace function public.coach_rollups(p_through date default null)
returns jsonb language sql stable set search_path = '' as $$
with t as (select coalesce(p_through, public.local_today() - 1) as through, public.day_one() as d1),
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
  select w.session_id, w.day, w.exercise, w.e1rm, w.rir, w.rest_min
    from public.workout_set_metrics w, t
   where w.day <= t.through and w.day >= t.d1 and not w.is_warmup
     and not public.flag_excludes_set(w.session_id, w.exercise, w.set_no, w.is_warmup)
),
ss as (select s.session_id, s.day, s.duration_min from public.workout_sessions s, t where s.day <= t.through and s.day >= t.d1),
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
      'sleep_avg_h', (select round(avg(hrs), 2) from sl2 where day between d.p_from and d.p_to),
      'nights', (select count(*) from sl2 where day between d.p_from and d.p_to),
      'bedtime_median', (select to_char(make_interval(mins => (percentile_cont(0.5) within group (order by bed))::int % 1440), 'HH24:MI')
                           from sl2 where day between d.p_from and d.p_to and bed is not null),
      'rhr_avg', (select round(avg(value), 1) from m where metric = 'resting_heart_rate' and day between d.p_from and d.p_to),
      'weigh_ins', (select count(*) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to),
      'weight_avg_lb', (select round(avg(value), 1) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to),
      'weight_first_lb', (select round(value, 1) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to order by day limit 1),
      'weight_last_lb', (select round(value, 1) from m where metric = 'weight_body_mass' and day between d.p_from and d.p_to order by day desc limit 1),
      'food_days', (select count(*) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'kcal_avg', (select round(avg(value)) from m where metric = 'dietary_energy' and day between d.p_from and d.p_to),
      'protein_avg_g', (select round(avg(value)) from m where metric = 'protein' and day between d.p_from and d.p_to),
      'steps_avg', (select round(avg(value)) from m where metric = 'step_count' and day between d.p_from and d.p_to),
      'sessions', (select count(*) from ss where day between d.p_from and d.p_to),
      'session_min_avg', (select round(avg(duration_min)) from ss where day between d.p_from and d.p_to),
      'working_sets', (select count(*) from ws where day between d.p_from and d.p_to),
      'avg_rir', (select round(avg(rir), 1) from ws where day between d.p_from and d.p_to),
      'avg_rest_min', (select round(avg(rest_min), 1) from ws where day between d.p_from and d.p_to),
      'best_e1rm', (select jsonb_object_agg(exercise, best) from (select exercise, max(e1rm) as best from ws where day between d.p_from and d.p_to group by exercise) x)
    )) as row
  from done d
),
kept as (
  -- a period with no data at all says nothing: leave it out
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
