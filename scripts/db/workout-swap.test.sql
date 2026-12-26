-- Swap (ADR-063): the substitute's sets live in workout_swap_sets, never in workout_sets, so v7 never
-- counts them for the original lift. Owner only.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset
select public.workout_skip_exercise(:'sid', 'Bench', 'Swapped for DB Press');
set local role authenticated;
insert into public.workout_swap_sets (session_id, original, substitute, set_no, weight, reps, rir)
  values (:'sid', 'Bench', 'DB Press', 1, 70, 10, 2), (:'sid', 'Bench', 'DB Press', 2, 70, 9, 1.5);
update public.workout_swap_sets set reps = 8 where session_id = :'sid' and set_no = 2;
delete from public.workout_swap_sets where session_id = :'sid' and set_no = 1;
select t.assert((select count(*) = 1 and max(reps) = 8 from public.workout_swap_sets where session_id = :'sid'), 'the owner adds, edits and deletes swap sets');
select t.assert(not exists (select 1 from public.workout_sets where session_id = :'sid' and exercise in ('Bench', 'DB Press')), 'no swap set reaches workout_sets');
select t.assert(exists (select 1 from public.workout_skips where session_id = :'sid' and exercise = 'Bench'), 'the original stays skipped');
reset role;
select t.raises(format($q$set local role authenticated; insert into public.workout_swap_sets (session_id, original, substitute, set_no, weight, reps) values (%L, 'Bench', ' bench ', 3, 70, 8)$q$, :'sid'), 'check constraint', 'not a swap for itself');
select t.raises(format($q$set local role authenticated; insert into public.workout_swap_sets (session_id, original, substitute, set_no, weight, reps, rir) values (%L, 'Bench', 'DB Press', 3, 70, 8, 0.3)$q$, :'sid'), 'check constraint', 'RIR in half steps');
select public.workout_delete_session(:'sid');
select t.assert(not exists (select 1 from public.workout_swap_sets where session_id = :'sid'), 'deleting the session removes its swap sets');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.workout_swap_sets), 'a non-owner sees none');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.workout_swap_sets (session_id, original, substitute, set_no, weight, reps) values (gen_random_uuid(), 'Bench', 'X', 1, 1, 1)$q$,
  'row-level security', 'a non-owner cannot add one');
rollback;
