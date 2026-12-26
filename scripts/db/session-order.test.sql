-- One-time exercise order for a dashboard session (migration 20261130000001, ADR-026; the rule is
-- migration 20261213000002, ADR-095). The program never changes; v7 never sees an order change (no
-- baseline reset); a lift is flagged not comparable for that session only when a lift for one of its
-- muscles moved around it, so it never sets a best, a stall or a target; restoring the program order
-- clears exactly those flags.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n <= 5 order by n;
select t.as_owner();
select public.workout_start(public.local_today() - 22, 'Anterior') as sid \gset
select t.raises(format($$select public.workout_set_order(%L, array['Bench','Barbell Squat'])$$, :'sid'), 'must list exactly', 'order must list every exercise');
select t.raises(format($$select public.workout_set_order(%L, array['Bench','Barbell Squat','Lat Pulldown'])$$, :'sid'), 'must list exactly', 'order must be this day''s exercises');
-- Fly first today (one time only): Fly and Bench (both chest) moved around each other, so both are
-- flagged; Squat (quads) only has Fly in front of it now, no muscle in common: not flagged.
select public.workout_set_order(:'sid', array['Low to High Cable Fly','Bench','Barbell Squat']);
select t.assert((select string_agg(exercise, ',' order by exercise) from public.data_flags where session_id = :'sid' and cleared_at is null
                  and effect = 'not_comparable' and note = public.session_order_flag_note()) = 'Bench,Low to High Cable Fly',
                'same-muscle moves flagged (Bench and Fly), Squat not');
-- Squat first instead: Squat and Bench share no muscle, so nothing is flagged and the old flags clear with why.
select public.workout_set_order(:'sid', array['Barbell Squat','Bench','Low to High Cable Fly']);
select t.assert((select exercise_sequence from public.workout_sessions where session_id = :'sid') = array['Barbell Squat','Bench','Low to High Cable Fly'], 'session stores today''s order');
select t.assert(not exists (select 1 from public.data_flags where session_id = :'sid' and cleared_at is null),
                'Squat before Bench: different muscles, nothing flagged');
select t.assert((select count(*) from public.data_flags where session_id = :'sid' and clear_note = 'No lift for the same muscle moved around it (ADR-095)') = 2,
                'the Fly-first flags cleared with the reason');
-- Back to Fly first for the rest of the session.
select public.workout_set_order(:'sid', array['Low to High Cable Fly','Bench','Barbell Squat']);
select t.assert((select payload from public.program_versions order by applied_at desc limit 1) is not null
                and (select count(*) from public.program_versions) = 1, 'program untouched (no new version)');
select public.workout_save_set(:'sid', 'Barbell Squat', false, 1, 235, 5, 1, null, null);
select public.workout_save_set(:'sid', 'Barbell Squat', false, 2, 235, 5, 1, 3, null);
select public.workout_save_set(:'sid', 'Bench', false, 1, 200, 3, 0, null, null);
select public.workout_save_set(:'sid', 'Bench', false, 2, 200, 2, 0, 3, null);
select public.workout_save_set(:'sid', 'Low to High Cable Fly', false, 1, 22.5, 6, 1, null, null);
select public.workout_save_set(:'sid', 'Low to High Cable Fly', false, 2, 22.5, 5, 1, 2, null);
select public.workout_finish(:'sid');
select t.assert((select string_agg(exercise || '=' || exercise_order, ',' order by exercise_order) from (select distinct exercise, exercise_order from public.workout_sets where session_id = :'sid') x)
                = 'Bench=1,Barbell Squat=2,Low to High Cable Fly=3', 'logged positions stay the program''s (v7 sees no order change)');
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n = 7;
select t.v7()::text as with6 \gset
-- Back to program order clears exactly the flags this made.
select public.workout_set_order(:'sid', array['Bench','Barbell Squat','Low to High Cable Fly']);
select t.assert((select exercise_sequence from public.workout_sessions where session_id = :'sid') is null, 'program order stored as null');
select t.assert(not exists (select 1 from public.data_flags where session_id = :'sid' and cleared_at is null), 'flags cleared when order restored');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
select t.raises(format($$select public.workout_set_order(%L, null)$$, :'sid'), 'not authorized', 'owner only');
rollback;

-- The flagged lifts were trained but not judged that day, and their baseline did not reset:
-- 5 earlier + the one-off + the next = 7 exposures since reset.
select t.assert((select bool_and((x->>'comparable')::boolean = false and x->>'beats_best' is null and x->>'top_of_range' is null)
                   from jsonb_array_elements((:'with6')::jsonb -> 'exposures') x
                  where x->>'exercise' in ('Bench', 'Low to High Cable Fly') and (x->>'day')::date = public.local_today() - 22),
                'same-muscle moves that day: not comparable, never a best or top of range');
select t.assert((select bool_and((x->>'comparable')::boolean) from jsonb_array_elements((:'with6')::jsonb -> 'exposures') x
                  where x->>'exercise' = 'Barbell Squat' and (x->>'day')::date = public.local_today() - 22),
                'Squat, moved but with no muscle in common, is judged as usual');
select t.assert((select string_agg(m->>'exercise' || '=' || (m->>'exposures_since_reset'), ',' order by m->>'exercise')
                   from jsonb_array_elements((:'with6')::jsonb -> 'status') m where m->>'exercise' in ('Bench', 'Low to High Cable Fly'))
                = 'Bench=7,Low to High Cable Fly=7', 'no baseline reset from the one-off order');

-- Renamed exercise keeps its muscle credits.
begin;
insert into public.exercise_muscle_credits (exercise, muscle, role, credit, status, source)
select 'Test Curl', muscle, 'limiter', 1, 'confirmed', 'ai' from public.muscles limit 1;
select t.as_owner();
select t.assert(public.exercise_carry_credits('Test Curl', 'Test Curl Renamed') = 1, 'one credit carried');
select t.assert((select status from public.exercise_muscle_credits where exercise = 'Test Curl Renamed') = 'provisional', 'carried credit is provisional');
select t.assert(public.exercise_carry_credits('Test Curl', 'Test Curl Renamed') = 0, 'never overwrites credits the new name has');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
select t.raises($$select public.exercise_carry_credits('a', 'b')$$, 'not authorized', 'owner only');
rollback;

-- Lifting at any time (migration 20261130000002): a session left open on an earlier day doesn't block the next one.
begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today() - 3, 'Anterior') as old \gset
select public.workout_save_set(:'old', 'Bench', false, 1, 185, 5, 1, null, null);
-- Submit never tapped; three days later a new workout starts.
select public.workout_start(public.local_today(), 'Posterior') as new \gset
select t.assert((select finished_at is not null from public.workout_sessions where session_id = :'old'), 'stale open session with sets is finished');
select t.assert((select count(*) from public.workout_sets where session_id = :'old') = 1, 'its sets are kept');
select t.assert(:'new' <> :'old', 'the new session is its own');
rollback;
begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today() - 3, 'Anterior') as old \gset
select t.raises($$select public.workout_start(public.local_today(), 'Posterior')$$, 'Finish or delete the open Anterior session first', 'a stale session with nothing logged still has to be deleted');
-- And today's open session still blocks a different one today (no silent finish of a workout in progress).
rollback;
begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior') as cur \gset
select public.workout_save_set(:'cur', 'Bench', false, 1, 185, 5, 1, null, null);
select t.raises($$select public.workout_start(public.local_today(), 'Posterior')$$, 'Finish or delete the open Anterior session first', 'today''s workout in progress is never auto-finished');
rollback;
