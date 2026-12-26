-- Refine Part 3 (ADR-054): Try numbers kept at Submit, same-day session order, the 120-minute rule in the rollups. As the owner role.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
update public.app_config set value = '2026-11-02' where key = 'day_one';
select t.seed_program();
select t.sheet('2026-11-04', '[{"name": "Bench", "sets": [[200, 6, 1, 2]]}]');
select t.sheet('2026-11-05', '[{"name": "Bench", "sets": [[200, 6, 1, 2]]}]');
update public.workout_sessions set duration_min = case when day = '2026-11-04' then 60 else 131 end where day in ('2026-11-04', '2026-11-05');
select t.assert((select (r->'weeks'->0->>'session_min_avg')::numeric = 60 from (select public.coach_rollups('2026-11-18') r) x),
  'a 131-minute session is not timed: the week averages the 60-minute one only');
select t.assert((select (public.coach_days('2026-11-05', '2026-11-05')->0->'sessions'->0->>'duration_min') is null), 'coach_days says not timed past 120 minutes');

select t.as_owner();
set local role authenticated;
select t.assert((select count(*) >= 2 from public.workout_set_metrics where day in ('2026-11-04', '2026-11-05')), 'the owner reads the set view with its new column');
select t.assert((select bool_and(session_started is null or session_started is not null) from public.workout_set_metrics), 'session_started is readable');
reset role;

-- workout_save_tries: owner only, open dashboard sessions only, the first copy is kept after Submit.
select t.sheet('2026-11-10', '[{"name": "Bench", "sets": [[200, 6, 1, 2]]}]', 'Anterior', '00000000-0000-4000-8000-0000000054a1');
update public.workout_sessions set source = 'dashboard', finished_at = null where session_id = '00000000-0000-4000-8000-0000000054a1';
select t.as_owner();
set local role authenticated;
select public.workout_save_tries('00000000-0000-4000-8000-0000000054a1', '{"Bench": {"sets": [{"weight": 185, "reps": 6}], "reason": null}}');
reset role;
select t.assert((select tries_shown->'Bench'->'sets'->0->>'weight' = '185' from public.workout_sessions where session_id = '00000000-0000-4000-8000-0000000054a1'), 'Submit saves what the logger showed');
update public.workout_sessions set finished_at = now() where session_id = '00000000-0000-4000-8000-0000000054a1';
select t.as_owner();
set local role authenticated;
select public.workout_save_tries('00000000-0000-4000-8000-0000000054a1', '{"Bench": {"sets": [{"weight": 999, "reps": 1}], "reason": null}}');
reset role;
select t.assert((select tries_shown->'Bench'->'sets'->0->>'weight' = '185' from public.workout_sessions where session_id = '00000000-0000-4000-8000-0000000054a1'), 'a finished session keeps its first copy');
rollback;
