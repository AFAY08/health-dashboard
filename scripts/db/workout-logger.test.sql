-- Dashboard workout logger (migration 20261128000001). Run by scripts/db/test.sh on a throwaway DB.
-- 1. Equivalence: the same workouts logged through the dashboard give v7 exactly the verdicts they
--    give when sent from the sheet (exposures, order, rest, statuses).
-- 2. The owner-only functions validate input and refuse what they should.
-- 3. A sheet import never overwrites or duplicates a dashboard session.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------------------------------------------------------------- 1. equivalence
begin;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts order by n;
select t.v7()::text as all_sheet \gset
rollback;

begin;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n <= 5 order by n;
-- Sessions 6-10 from the dashboard; 7 and 9 typed out of program order (renumbering must fix it).
select t.dash(public.local_today() + day_offset, ex, 'Anterior', n in (7, 9)) from t.workouts where n > 5 order by n;
select t.v7()::text as mixed \gset
select t.assert((select count(*) from public.workout_sessions where source = 'dashboard' and finished_at is not null) = 5,
                'five finished dashboard sessions');
select t.assert((select count(*) from public.workout_sessions where raw_file_id is null) = 5, 'dashboard sessions have no Drive file');
rollback;

select t.assert((:'all_sheet')::jsonb -> 'exposures' = (:'mixed')::jsonb -> 'exposures', 'v7 exposures identical for dashboard and sheet sessions');
select t.assert((:'all_sheet')::jsonb -> 'status' = (:'mixed')::jsonb -> 'status', 'v7 movement statuses identical');
select t.assert((:'all_sheet')::jsonb -> 'muscles' = (:'mixed')::jsonb -> 'muscles', 'v7 muscle volume identical');
select t.assert((:'all_sheet')::jsonb -> 'stalls' = (:'mixed')::jsonb -> 'stalls', 'v7 stall cards identical');
select t.assert((:'all_sheet')::jsonb -> 'summary' = (:'mixed')::jsonb -> 'summary', 'exercise session summaries identical');
-- And the verdicts are real ones, not empty sets that trivially match.
select t.assert(jsonb_array_length((:'mixed')::jsonb -> 'status') = 3, 'three movements have a status');
select t.assert((select string_agg(m->>'exercise' || '=' || (m->>'status'), ', ' order by m->>'exercise')
                   from jsonb_array_elements((:'mixed')::jsonb -> 'status') m)
                = 'Barbell Squat=stalled, Bench=progressing, Low to High Cable Fly=progressing',
                'statuses: Squat stalled (3 flat), Bench and Fly progressing');
select t.assert((select bool_or((x->>'ex_order')::int = 2) from jsonb_array_elements((:'mixed')::jsonb -> 'exposures') x
                  where x->>'exercise' = 'Low to High Cable Fly' and (x->>'day')::date = public.local_today() - 22),
                'skipped exercise renumbers like the sheet (Fly 2nd)');

-- ---------------------------------------------------------------- 2. validation and permissions
begin;
select t.seed_program();
select t.sheet(public.local_today() - 3, (select ex from t.workouts where n = 1), 'Anterior', '00000000-0000-4000-8000-00000000aaaa');
select set_config('request.jwt.claims', '{"email":"someone@else"}', false);
select t.raises($$select public.workout_start(public.local_today(), 'Anterior')$$, 'not authorized', 'non-owner cannot start');
select t.as_owner();
select t.raises($$select public.workout_start(public.local_today() + 1, 'Anterior')$$, 'Pick today or an earlier day', 'future day refused');
select t.raises($$select public.workout_start(public.local_today(), 'Legs')$$, 'Legs is not a day in the current program', 'unknown day type refused');
select t.raises($$select public.workout_start(public.local_today() - 3, 'Anterior')$$, 'is already logged', 'no duplicate of a sheet session');
select public.workout_start(public.local_today(), 'Anterior', '06:45', ' first ') as sid \gset
select t.assert(public.workout_start(public.local_today(), 'Anterior') = :'sid', 'repeated Start resumes the open session');
select t.raises($$select public.workout_start(public.local_today() - 1, 'Posterior')$$, 'Finish or delete the open Anterior session first', 'one open session at a time');
select t.raises(format($$select public.workout_save_set(%L, 'Bench', false, 1, 185, 5, null)$$, :'sid'), 'RIR is required on working sets', 'RIR required on working sets');
select t.raises(format($$select public.workout_save_set(%L, 'Bench', false, 1, 185, 5, 6)$$, :'sid'), 'RIR must be 0-5', 'RIR range');
select t.raises(format($$select public.workout_save_set(%L, 'Bench', false, 1, 185, 101, 1)$$, :'sid'), 'Reps must be', 'reps range');
select t.raises(format($$select public.workout_save_set(%L, 'Lat Pulldown', false, 1, 100, 5, 1)$$, :'sid'), 'is not on Anterior', 'exercise must be on this day type');
select t.raises(format($$select public.workout_finish(%L)$$, :'sid'), 'at least one working set', 'finish needs a working set');
select public.workout_save_set(:'sid', 'Bench', true, 1, 135, 8, 3, null, null);          -- warmup: RIR dropped
select public.workout_save_set(:'sid', 'Low to High Cable Fly', false, 1, 20, 7, 1, 2, 'pump');
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 2, 3, null);
select t.assert((select rir is null from public.workout_sets where session_id = :'sid' and is_warmup), 'warmup stores no RIR');
select t.assert((select string_agg(exercise || ':' || exercise_order, ',' order by exercise_order) from (select distinct exercise, exercise_order from public.workout_sets where session_id = :'sid') x)
                = 'Bench:1,Low to High Cable Fly:2', 'order follows the program, not the typing');
select public.workout_save_set(:'sid', 'Bench', false, 1, 190, 4, 1, 3, null);            -- edit = same set again
select t.assert((select weight = 190 and reps = 4 and rir = 1 from public.workout_sets where session_id = :'sid' and exercise = 'Bench' and not is_warmup and set_no = 1), 'saving a set again edits it');
select t.assert((select count(*) from public.workout_sets where session_id = :'sid') = 3, 'an edit does not add a row');
select public.workout_save_set(:'sid', 'Barbell Squat', false, 1, 225, 5, 2, null, null);
select t.assert((select exercise_order from public.workout_sets where session_id = :'sid' and exercise = 'Low to High Cable Fly') = 3, 'Fly is 3rd once Squat is logged');
select public.workout_delete_set(:'sid', 'Barbell Squat', false, 1);
select t.assert((select exercise_order from public.workout_sets where session_id = :'sid' and exercise = 'Low to High Cable Fly') = 2, 'deleting Squat renumbers Fly back to 2nd');
select public.workout_update_session(:'sid', public.local_today() - 1, '07:00', 'moved');
select t.assert((select day = public.local_today() - 1 and start_time = '07:00' and session_note = 'moved' from public.workout_sessions where session_id = :'sid'), 'session date, start and note edit');
select public.workout_finish(:'sid');
select t.assert((select finished_at is not null and sent_at is not null from public.workout_sessions where session_id = :'sid'), 'finish stamps the session');
select t.assert((select first_seen <= public.local_today() - 1 and not unilateral from public.exercise_catalog where name = 'Low to High Cable Fly'), 'exercise catalog updated like a sheet ingest');
select t.raises($$select public.workout_save_set('00000000-0000-4000-8000-00000000aaaa', 'Bench', false, 1, 1, 1, 1)$$, 'Sheet sessions can''t be edited here', 'sheet sessions are read-only here');
-- Direct writes stay closed to the dashboard role; only the functions write.
set role authenticated;
select t.raises($$insert into public.workout_sessions (session_id, day, day_name, source_modified_time, source) values (gen_random_uuid(), current_date, 'Anterior', now(), 'dashboard')$$,
                'permission denied', 'authenticated cannot insert sessions directly');
select t.assert((select count(*) from public.workout_sets where session_id = :'sid') = 3, 'owner reads the sets through RLS');
select public.workout_save_set(:'sid', 'Bench', false, 2, 185, 4, 1, 3, null);             -- the dashboard role may call the functions
select t.assert((select count(*) from public.workout_sets where session_id = :'sid') = 4, 'owner saves a set through the function');
reset role;
insert into public.data_flags (scope, session_id, kind, effect, source) values ('session', :'sid', 'other', 'exclude', 'lifter');
select public.workout_delete_session(:'sid');
select t.assert(not exists (select 1 from public.workout_sessions where session_id = :'sid'), 'session deleted');
select t.assert(not exists (select 1 from public.workout_sets where session_id = :'sid'), 'its sets deleted');
select t.assert((select cleared_at is not null from public.data_flags where session_id = :'sid'), 'its flags cleared');
rollback;

-- ---------------------------------------------------------------- 3. sheet guard
begin;
select t.seed_program();
select t.dash(public.local_today() - 2, (select ex from t.workouts where n = 1)) as did \gset
select t.assert(t.sheet(public.local_today() - 2, (select ex from t.workouts where n = 2)) = 'superseded', 'sheet copy of a dashboard day is skipped');
select t.assert((select count(*) from public.workout_sessions where day = public.local_today() - 2) = 1, 'no duplicate session');
select t.assert((select r.status = 'superseded' and r.warnings::text like '%logged in the dashboard%' from public.raw_files r
                  where r.kind = 'session' order by r.created_at desc limit 1), 'the skipped file says why');
select t.assert(t.sheet(public.local_today() - 30, (select ex from t.workouts where n = 2), 'Anterior', :'did') = 'superseded', 'sheet file with a dashboard session id is skipped');
select t.assert((select day = public.local_today() - 2 and source = 'dashboard' from public.workout_sessions where session_id = :'did'), 'dashboard session untouched');
select t.assert((select max(weight) from public.workout_sets where session_id = :'did' and exercise = 'Bench') = 185, 'dashboard sets untouched');
select t.assert(t.sheet(public.local_today() - 2, (select ex from t.workouts where n = 2), 'Posterior') = 'ingested', 'another day type that day still ingests');
rollback;
