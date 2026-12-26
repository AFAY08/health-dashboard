-- RIR in half steps (migration 20261128000005). Run by scripts/db/test.sh on a throwaway DB.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 1.5, null, null);
select t.assert((select rir from public.workout_sets where session_id = :'sid' and exercise = 'Bench' and set_no = 1) = 1.5, 'RIR 1.5 stored as 1.5');
select t.assert((select e1rm from public.workout_set_metrics where session_id = :'sid' and exercise = 'Bench' and set_no = 1) = round(185 * (1 + 6.5 / 30.0), 1), 'e1RM uses the half step');
select t.assert((select avg_rir from public.exercise_session_summary where session_id = :'sid' and exercise = 'Bench') = 1.5, 'session summary averages it');
select public.workout_save_set(:'sid', 'Bench', false, 2, 185, 5, 0.5, 3, null);
select t.raises(format($q$select public.workout_save_set(%L, 'Bench', false, 3, 185, 5, 1.3, null, null)$q$, :'sid'), 'steps of 0.5', 'only half steps');
select t.raises(format($q$select public.workout_save_set(%L, 'Bench', false, 3, 185, 5, 5.5, null, null)$q$, :'sid'), 'steps of 0.5', 'still 0-5');
rollback;
