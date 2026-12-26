-- Sets not done (migration 20261214000001, ADR-097): an unfinished set comes off this session only;
-- the program keeps its sets. Run by scripts/db/test.sh on a throwaway DB.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
select t.as_owner();
select count(*) as versions from public.program_versions \gset
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset

-- Nothing saved yet: that is a Skip, not a set not done.
select t.raises(format($q$select public.workout_drop_set(%L, 'Low to High Cable Fly')$q$, :'sid'), 'Nothing saved on Low to High Cable Fly', 'a lift with no set saved is skipped, not shortened');
select public.workout_save_set(:'sid', 'Bench', true, 1, 135, 8, null, null, null);
select t.raises(format($q$select public.workout_drop_set(%L, 'Bench')$q$, :'sid'), 'Nothing saved on Bench', 'a warmup is not a working set');
select t.raises(format($q$select public.workout_drop_set(%L, 'Lat Pulldown')$q$, :'sid'), 'is not on Anterior', 'only the session''s program exercises');

-- One of two Fly sets done: the second comes off this session.
select public.workout_save_set(:'sid', 'Low to High Cable Fly', false, 1, 20, 7, 1, null, null);
select t.assert(public.workout_drop_set(:'sid', 'Low to High Cable Fly') = 1, 'one set not done');
select t.assert((select dropped_sets from public.workout_sessions where session_id = :'sid') = '{"Low to High Cable Fly": 1}'::jsonb, 'stored on the session');
select t.raises(format($q$select public.workout_drop_set(%L, 'Low to High Cable Fly')$q$, :'sid'), 'Every set left on Low to High Cable Fly is saved', 'never under the sets saved');

-- The program is untouched: same versions, still 2 Fly sets.
select t.assert((select count(*) from public.program_versions) = :versions, 'no new program version');
select t.assert((select (public.program_entry(s.program_version, s.day_name, 'Low to High Cable Fly')->>'sets')::int from public.workout_sessions s where s.session_id = :'sid') = 2, 'the program keeps 2 Fly sets');
select t.assert((select count(*) from public.workout_sets where session_id = :'sid' and exercise = 'Low to High Cable Fly') = 1, 'the saved set stays');

-- Put back, then take off again after the session is submitted (fixing it afterwards).
select t.assert(public.workout_drop_set(:'sid', 'Low to High Cable Fly', false) = 0, 'put back');
select t.assert((select dropped_sets from public.workout_sessions where session_id = :'sid') = '{}'::jsonb, 'put back clears it');
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 2, null, null);
select public.workout_finish(:'sid');
select t.assert(public.workout_drop_set(:'sid', 'Bench') = 1, 'a submitted session can still be fixed');
select t.assert(public.workout_drop_set(:'sid', 'Low to High Cable Fly') = 1, 'two lifts each keep their own count');
select t.assert((select dropped_sets from public.workout_sessions where session_id = :'sid') = '{"Bench": 1, "Low to High Cable Fly": 1}'::jsonb, 'both stored');

-- The column only holds an object.
select t.raises(format($q$update public.workout_sessions set dropped_sets = '[]' where session_id = %L$q$, :'sid'), 'workout_sessions_dropped_sets_object', 'an object only');

-- Owner only.
select set_config('request.jwt.claims', '{"email":"someone@else"}', false);
select t.raises(format($q$select public.workout_drop_set(%L, 'Bench')$q$, :'sid'), 'not authorized', 'owner only');
rollback;
