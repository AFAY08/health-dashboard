-- Skipped exercises (migration 20261128000004). Run by scripts/db/test.sh on a throwaway DB.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset
select public.workout_skip_exercise(:'sid', 'Barbell Squat', 'knee felt off');
select t.assert((select reason from public.workout_skips where session_id = :'sid' and exercise = 'Barbell Squat') = 'knee felt off', 'skip stored with its reason');
select public.workout_skip_exercise(:'sid', 'Barbell Squat', '');
select t.assert((select reason is null from public.workout_skips where session_id = :'sid' and exercise = 'Barbell Squat'), 'skip again: reason optional');
select t.raises(format($q$select public.workout_skip_exercise(%L, 'Lat Pulldown')$q$, :'sid'), 'is not on Anterior', 'only program exercises');
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 2, null, null);
select t.raises(format($q$select public.workout_skip_exercise(%L, 'Bench')$q$, :'sid'), 'has sets logged', 'an exercise with sets cannot be skipped');
select public.workout_save_set(:'sid', 'Barbell Squat', false, 1, 225, 5, 2, null, null);
select t.assert(not exists (select 1 from public.workout_skips where session_id = :'sid' and exercise = 'Barbell Squat'), 'logging a set clears the skip');
select public.workout_skip_exercise(:'sid', 'Low to High Cable Fly', null);
select public.workout_unskip_exercise(:'sid', 'Low to High Cable Fly');
select t.assert(not exists (select 1 from public.workout_skips where session_id = :'sid'), 'unskip removes it');
select public.workout_skip_exercise(:'sid', 'Low to High Cable Fly', null);
select public.workout_delete_session(:'sid');
select t.assert(not exists (select 1 from public.workout_skips where session_id = :'sid'), 'deleting the session removes its skips');
select set_config('request.jwt.claims', '{"email":"someone@else"}', false);
select t.raises(format($q$select public.workout_skip_exercise(%L, 'Bench')$q$, gen_random_uuid()), 'not authorized', 'owner only');
rollback;
