-- coach_rollups (ADR-020): finished weeks and months only; excluded and incomplete data stay out.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
update public.app_config set value = '2026-11-02' where key = 'day_one';
insert into public.raw_files (id, drive_file_id, md5, name, kind, modified_time, payload, status)
values ('00000000-0000-4000-8000-00000000c901', 'f-cr', 'md5-cr', 'HealthAutoExport-2026-11-18.json', 'health', now(), '{}', 'ingested');
-- Two finished weeks (Nov 2-8, Nov 9-15) and the unfinished Nov 16 week.
insert into public.day_coverage (day, has_nutrition, has_sleep, has_vitals, has_activity, metric_count, raw_file_id, source_modified_time)
select d::date, true, true, false, false, 1, '00000000-0000-4000-8000-00000000c901', now() from generate_series(date '2026-11-02', date '2026-11-18', interval '1 day') d;
insert into public.daily_metrics (day, metric, value, raw_file_id)
select d::date, 'weight_body_mass', 158 + (d::date - date '2026-11-02') * 0.1, '00000000-0000-4000-8000-00000000c901' from generate_series(date '2026-11-02', date '2026-11-18', interval '1 day') d;
update public.daily_metrics set value = 400, is_outlier = true where day = '2026-11-08' and metric = 'weight_body_mass';
insert into public.daily_metrics (day, metric, value, raw_file_id) values
  ('2026-11-05', 'dietary_energy', 2900, '00000000-0000-4000-8000-00000000c901'), ('2026-11-06', 'dietary_energy', 1200, '00000000-0000-4000-8000-00000000c901');
insert into public.sleep_sessions (day, total_sleep_hr, sleep_start, raw_file_id) values
  ('2026-11-03', 7, '2026-11-03T04:00:00Z', '00000000-0000-4000-8000-00000000c901'), ('2026-11-04', 8, '2026-11-04T05:00:00Z', '00000000-0000-4000-8000-00000000c901'), ('2026-11-10', 6, '2026-11-10T06:00:00Z', '00000000-0000-4000-8000-00000000c901');

select t.assert((select jsonb_array_length(r->'weeks') = 2 and (r->'weeks'->-1->>'to') = '2026-11-15' from (select public.coach_rollups('2026-11-18') r) x),
  'only finished weeks; the week of Nov 16 is still open');
select t.assert((select (r->'weeks'->0->>'sleep_avg_h')::numeric = 7.5 and (r->'weeks'->0->>'nights')::int = 2 and r->'weeks'->0->>'bedtime_median' = '23:30'
  from (select public.coach_rollups('2026-11-18') r) x), 'week sleep average, nights and median bedtime (local time)');
select t.assert((select (r->'weeks'->0->>'kcal_avg')::numeric = 2900 and (r->'weeks'->0->>'food_days')::int = 1 from (select public.coach_rollups('2026-11-18') r) x),
  'a day under 1,800 kcal is incomplete and stays out of the average');
select t.assert((select (r->'weeks'->0->>'weight_last_lb')::numeric < 200 from (select public.coach_rollups('2026-11-18') r) x), 'outlier weigh-ins stay out');
select t.assert((select jsonb_array_length(r->'months') = 0 from (select public.coach_rollups('2026-11-18') r) x), 'November is not finished yet');
select t.assert((select jsonb_array_length(r->'months') = 1 and (r->'months'->0->>'from') = '2026-11-01' from (select public.coach_rollups('2026-12-01') r) x),
  'a finished month is summarized');

-- v2 detail (20261129000004): spread, per-lift, sleep -> performance, drill-down days
select t.seed_program();
select t.sheet('2026-11-04', '[{"name": "Bench", "sets": [[200, 6, 1, 2], [200, 5, 1, 2]]}]');
select t.sheet('2026-11-10', '[{"name": "Bench", "sets": [[200, 4, 1, 2], [200, 4, 1, 2]]}]');
select t.assert((select (r->'weeks'->0->>'sleep_min_h')::numeric = 7 and (r->'weeks'->0->>'sleep_max_h')::numeric = 8
  from (select public.coach_rollups('2026-11-18') r) x), 'week sleep spread (min/max)');
select t.assert((select (r->'weeks'->0->'lifts'->'Bench'->>'sessions')::int = 1 and r->'weeks'->0->'lifts'->'Bench'->>'top_set' = '200 x 6'
  from (select public.coach_rollups('2026-11-18') r) x), 'per-lift detail: sessions and the top set');
select t.assert((select (r->'weeks'->1->'after_short_nights'->>'sessions')::int = 1 and (r->'weeks'->1->'after_short_nights'->>'avg_e1rm_change_pct')::numeric < 0
  from (select public.coach_rollups('2026-11-18') r) x), 'the night before vs the session: a 6 h night, e1RM down vs the previous session');
select t.assert((select (r->'weeks'->0->>'weight_slope_lb_wk')::numeric between 0.6 and 0.8 from (select public.coach_rollups('2026-11-18') r) x),
  'weight slope in lb per week (0.1 lb/day = 0.7)');
select t.assert((select jsonb_array_length(public.coach_days('2026-11-02', '2026-11-08')) = 7), 'drill-down: one row per day');
select t.assert((select d->'sessions'->0->'lifts'->0->>'exercise' = 'Bench' and jsonb_array_length(d->'sessions'->0->'lifts'->0->'sets') = 2
  from jsonb_array_elements(public.coach_days('2026-11-02', '2026-11-08')) d where d->>'day' = '2026-11-04'), 'drill-down: every working set of a session');
select t.raises($q$select public.coach_days('2026-01-01', '2026-11-08')$q$, 'at most 92 days', 'drill-down is capped at 92 days');

-- audit fixes (20261129000005)
-- tiers meet with no gap: two years on, November 2026 is in a quarter, not the months
select t.assert((select jsonb_array_length(r->'quarters') = 1 and r->'quarters'->0->>'from' = '2026-10-01'
  and coalesce((select min(v->>'from') from jsonb_array_elements(r->'months') v), '2027-01-01') >= '2027-01-01'
  from (select public.coach_rollups('2028-12-31') r) x), 'older history rolls up into quarters; months start where quarters end');
-- a not_comparable session (different gym) counts as training but never sets the best or a change
select t.sheet('2026-11-12', '[{"name": "Bench", "sets": [[260, 8, 1, 2], [260, 8, 1, 2]]}]');
insert into public.data_flags (scope, session_id, kind, effect, source)
  select 'session', session_id, 'different_gym', 'not_comparable', 'lifter' from public.workout_sessions where day = '2026-11-12';
select t.assert((select (b->>'sessions')::int = 2 and (b->>'not_comparable_sessions')::int = 1 and (b->>'best_e1rm')::numeric < 300
  from (select public.coach_rollups('2026-11-18')->'weeks'->1->'lifts'->'Bench' b) x), 'not_comparable: counted as training, never the best');
-- a change across a long break isn't a change (no short-night effect from time off)
select t.sheet('2026-12-14', '[{"name": "Bench", "sets": [[150, 4, 1, 2], [150, 4, 1, 2]]}]');
insert into public.sleep_sessions (day, total_sleep_hr, sleep_start, raw_file_id) values ('2026-12-14', 5, '2026-12-14T06:00:00Z', '00000000-0000-4000-8000-00000000c901');
select t.assert((select not (w ? 'after_short_nights') and (w->'lifts'->'Bench'->>'avg_change_pct') is null
  from jsonb_array_elements(public.coach_rollups('2026-12-21')->'weeks') w where w->>'from' = '2026-12-14'), 'a session 34 days after the last one has no change');
-- training vs rest days use every session, before day one too
update public.app_config set value = '2026-11-20' where key = 'day_one';
select t.assert((select (w->>'kcal_training_days_avg') is null and (w->>'kcal_rest_days_avg')::numeric = 2900
  from (select public.coach_rollups('2026-11-18')->'weeks'->0 w) x), 'training-day split: Nov 5 (no session) is a rest day');
update public.app_config set value = '2026-11-02' where key = 'day_one';
-- the drill-down shows a logged-but-incomplete food day, marked as not counted
select t.assert((select (d->>'kcal')::numeric = 1200 and (d->>'food_counted')::boolean = false
  from jsonb_array_elements(public.coach_days('2026-11-06', '2026-11-06')) d), 'drill-down: an incomplete day shows its kcal with food_counted false');
rollback;
