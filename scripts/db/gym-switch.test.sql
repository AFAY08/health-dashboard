-- Home and college gyms (migration 20261213000003, ADR-096). One toggle; a session is saved at the
-- toggle's gym; a checked lift gets a ratio the first time it is done at the other gym (its e1RM set
-- equal to the session before; the anchor is the better of the first two sessions there); weights are
-- converted on read into the toggle's gym, never rewritten; unchecked lifts never convert; the two
-- calibration sessions are never a beat, a regression or a stall; owner-only actions refuse strangers.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
-- Five sessions at college. Fly's last one: 20 x 8 @1 twice (e1RM 20 x 1.3 = 26.0).
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n <= 5 order by n;

-- Defaults: college, every past session at college, the checkbox from the seed and the name rule.
select t.assert(public.current_gym() = 'college', 'the toggle starts at college');
select t.assert((select bool_and(gym = 'college') from public.workout_sessions), 'past sessions are at college');
select t.assert(not public.exercise_home_differs('Bench') and not public.exercise_home_differs('SLDL')
                and not public.exercise_home_differs('Wrist Curl') and not public.exercise_home_differs('Wrist Extension'),
                'Bench, SLDL and the wrist lifts are the same at both gyms (seeded)');
select t.assert(not public.exercise_home_differs('Barbell Squat') and not public.exercise_home_differs('Recline Dumbbell Curl'),
                'barbell and dumbbell lifts are the same at both gyms (name rule)');
select t.assert(public.exercise_home_differs('Low to High Cable Fly') and public.exercise_home_differs('Lat Pulldown'),
                'machines and cables differ at home unless unticked');
select t.assert(not exists (select 1 from public.gym_ratios()), 'one gym in the history: no ratios');
select t.assert((select bool_and(weight = logged_weight and gym_role is null) from public.workout_set_metrics),
                'one gym: the view is the logged numbers');

-- The toggle. A session started today and still open follows it.
select t.as_owner();
select public.workout_start(public.local_today(), 'Posterior') as open_sid \gset
select t.assert((select gym from public.workout_sessions where session_id = :'open_sid') = 'college', 'started at college');
select public.gym_set('home');
select t.assert(public.current_gym() = 'home', 'toggle flipped to home');
select t.assert((select gym from public.workout_sessions where session_id = :'open_sid') = 'home', 'the open session today follows the toggle');
select public.workout_delete_session(:'open_sid');
select t.raises($$select public.gym_set('hotel')$$, 'Pick college or home', 'only the two gyms');

-- First time at home: Fly 30 x 8 @1 (e1RM 39.0). Bench is a barbell: same numbers.
select t.dash(public.local_today() - 20, '[{"name":"Bench","sets":[[190,6,2,3],[190,5,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[30,8,1,2],[30,8,1,2]]}]') as h1 \gset
select t.assert((select gym from public.workout_sessions where session_id = :'h1') = 'home', 'a session started at home is saved at home');
select t.assert((select ratio = 1.5 and provisional and anchor_gym = 'home' and anchor_session = :'h1'
                   from public.gym_ratios() where exercise = 'Low to High Cable Fly'),
                'one home session: provisional ratio 39.0 / 26.0 = 1.5');
select t.assert(not exists (select 1 from public.gym_ratios() where exercise in ('Bench', 'Barbell Squat')), 'unchecked lifts get no ratio');
select t.assert((select bool_and(weight = 30 and logged_weight = 20) from public.workout_set_metrics m
                   join public.workout_sessions s using (session_id)
                  where m.exercise = 'Low to High Cable Fly' and s.gym = 'college' and m.logged_weight = 20),
                'at home, college Fly 20 lb reads as 30 lb; the logged number is kept');
select t.assert((select bool_and(weight = logged_weight) from public.workout_set_metrics where exercise in ('Bench', 'Barbell Squat')),
                'Bench and Squat are never converted');

-- Second time at home: Fly 32.5 x 8 @1 (e1RM 42.3). The better of the two is the anchor.
select t.dash(public.local_today() - 17, '[{"name":"Bench","sets":[[190,6,2,3],[190,6,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[32.5,8,1,2],[32.5,8,1,2]]}]') as h2 \gset
select t.assert((select ratio = 1.6269 and not provisional and anchor_session = :'h2' and cal_sessions = array[:'h1', :'h2']::uuid[]
                   from public.gym_ratios() where exercise = 'Low to High Cable Fly'),
                'two home sessions: the better one (42.3 / 26.0) fixes the ratio');
select t.assert((select string_agg(distinct gym_role, ',') from public.workout_set_metrics where session_id = :'h1' and exercise = 'Low to High Cable Fly') = 'calibration'
                and (select string_agg(distinct gym_role, ',') from public.workout_set_metrics where session_id = :'h2' and exercise = 'Low to High Cable Fly') = 'anchor',
                'the other first session is calibration, the better one the anchor');

-- Third time at home: one more rep. Progress on the home baseline.
select t.dash(public.local_today() - 14, '[{"name":"Bench","sets":[[195,5,2,3],[195,5,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[32.5,9,1,2],[32.5,8,1,2]]}]') as h3 \gset
select t.v7()::text as at_home \gset

-- Back to college: the same history, in college numbers.
select public.gym_set('college');
select t.v7()::text as at_college \gset
select t.assert((select bool_and(abs(weight - 32.5 / 1.6269) < 0.01) from public.workout_set_metrics
                  where session_id = :'h2' and exercise = 'Low to High Cable Fly'),
                'at college, home Fly 32.5 lb reads as 19.98 lb');
select t.assert((select bool_and(weight = logged_weight) from public.workout_set_metrics m join public.workout_sessions s using (session_id)
                  where s.gym = 'college'), 'at college, college sessions are their logged numbers');
select t.assert((select top_weight = round(32.5 / 1.6269, 2) and logged_top_weight = 32.5 and gym = 'home'
                   from public.exercise_session_summary where session_id = :'h2' and exercise = 'Low to High Cable Fly'),
                'the session summary converts the top weight and keeps the logged one and the gym');

-- Fix a session's gym afterwards (only dashboard sessions, owner only).
select public.workout_set_gym(:'h3', 'college');
select t.assert((select gym from public.workout_sessions where session_id = :'h3') = 'college', 'a session''s gym can be fixed');
select t.assert((select ratio from public.gym_ratios() where exercise = 'Low to High Cable Fly') = 1.6269, 'the ratio comes from the first two home sessions');
select public.workout_set_gym(:'h3', 'home');
select t.raises(format($$select public.workout_set_gym(%L, 'gym')$$, :'h3'), 'Pick college or home', 'session gym is one of the two');

-- Back at college (migration 20261213000004): the first session back starts college's numbers again,
-- the next is judged against it. Fly 20 is heavier than home 32.5 converted (19.98), but steps don't
-- compare across machines: it is neither a beat nor a miss. The anchor's best is its own numbers.
select t.dash(public.local_today() - 11, '[{"name":"Bench","sets":[[195,6,2,3],[195,5,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,5,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,9,1,2],[20,8,1,2]]}]') as c1 \gset
select t.dash(public.local_today() - 8, '[{"name":"Bench","sets":[[195,6,2,3],[195,6,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,5,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,9,1,2],[20,9,1,2]]}]') as c2 \gset
select t.assert((select gym from public.workout_sessions where session_id = :'c1') = 'college', 'back at college');
select t.v7()::text as back \gset
create temp table back_x on commit drop as
  select x->>'exercise' as exercise, (x->>'day')::date - public.local_today() as d, x->>'beats_best' as beats,
         (x->>'best_top')::numeric as best_top, (x->>'best_reps')::int as best_reps, (x->>'stall_streak')::int as stall
    from jsonb_array_elements((:'back')::jsonb -> 'exposures') x;
select t.assert((select beats is null and abs(best_top - 32.5 / 1.6269) < 0.01 and best_reps = 16
                   from back_x where exercise = 'Low to High Cable Fly' and d = -17),
                'the anchor is the home baseline: its own numbers are the best, not the converted college best');
select t.assert((select beats = 'true' and best_reps = 17 from back_x where exercise = 'Low to High Cable Fly' and d = -14),
                'one more rep than the anchor beats it');
select t.assert((select beats is null and best_top = 20 and best_reps = 17 and stall = 0
                   from back_x where exercise = 'Low to High Cable Fly' and d = -11),
                'the first session back at college restarts the best: neither a beat nor a miss');
select t.assert((select beats = 'true' and best_reps = 18 from back_x where exercise = 'Low to High Cable Fly' and d = -8),
                'the next college session is judged against the first one back');
select t.assert((select beats is not null from back_x where exercise = 'Bench' and d = -11),
                'an unticked lift is judged across the switch as usual');
select t.assert((select ratio from public.gym_ratios() where exercise = 'Low to High Cable Fly') = 1.6269,
                'sessions back at college leave the ratio alone');

-- The checkbox.
select t.assert(public.exercise_set_home_differs('Bench', true), 'tick Bench: changed');
select t.assert(public.exercise_home_differs('Bench'), 'Bench now differs at home');
select t.assert(public.exercise_set_home_differs('Bench', false) and not public.exercise_set_home_differs('Bench', false),
                'untick Bench: changed, then nothing to change');

-- gym_state: the toggle, each program lift's checkbox and ratio.
select t.assert((select public.gym_state() ->> 'gym') = 'college', 'state: the toggle');
select t.assert((select (public.gym_state() -> 'lifts' -> 'Low to High Cable Fly' ->> 'ratio')::numeric) = 1.6269
                and (select (public.gym_state() -> 'lifts' -> 'Low to High Cable Fly' ->> 'differs')::boolean)
                and (select public.gym_state() -> 'lifts' -> 'Bench' ->> 'ratio') is null
                and not (select (public.gym_state() -> 'lifts' -> 'Bench' ->> 'differs')::boolean),
                'state: Fly differs with its ratio, Bench does not');

-- The owner role reads all of it (RLS), a stranger is refused.
set local role authenticated;
select t.assert((select count(*) from public.gym_settings) = 1, 'owner role reads the toggle');
select t.assert((select count(*) from public.workout_set_metrics where gym = 'home') > 0, 'owner role reads the converted view');
select t.assert((select public.gym_state() ->> 'gym') = 'college', 'owner role reads gym_state');
select public.gym_set('home');
select public.gym_set('college');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
select t.assert(public.current_gym() = 'college', 'a stranger sees only the default');
select t.raises($$select public.gym_set('home')$$, 'not authorized', 'gym_set is owner only');
select t.raises(format($$select public.workout_set_gym(%L, 'home')$$, :'h3'), 'not authorized', 'workout_set_gym is owner only');
select t.raises($$select public.exercise_set_home_differs('Bench', true)$$, 'not authorized', 'the checkbox is owner only');
rollback;

-- v7 judged the switch, not the gym: the calibration session is not comparable, the anchor is never a
-- beat (no regression going home, no jump), the next home session beats the converted best, and the
-- verdicts are the same whichever gym the toggle shows.
select t.assert((select bool_and((x->>'comparable')::boolean = false and x->>'beats_best' is null)
                   from jsonb_array_elements((:'at_home')::jsonb -> 'exposures') x
                  where x->>'exercise' = 'Low to High Cable Fly' and (x->>'day')::date = public.local_today() - 20),
                'the other calibration session is not judged');
select t.assert((select bool_and(x->>'beats_best' is null and (x->>'stall_streak')::int = 0)
                   from jsonb_array_elements((:'at_home')::jsonb -> 'exposures') x
                  where x->>'exercise' = 'Low to High Cable Fly' and (x->>'day')::date = public.local_today() - 17),
                'the anchor is neither a beat nor a miss');
select t.assert((select bool_and((x->>'beats_best')::boolean)
                   from jsonb_array_elements((:'at_home')::jsonb -> 'exposures') x
                  where x->>'exercise' = 'Low to High Cable Fly' and (x->>'day')::date = public.local_today() - 14),
                'one more rep at home beats the converted best');
select t.assert((select jsonb_agg(x - 'top_weight' - 'best_top' order by x->>'day_name', x->>'exercise', x->>'day')
                   from jsonb_array_elements((:'at_home')::jsonb -> 'exposures') x)
                = (select jsonb_agg(x - 'top_weight' - 'best_top' order by x->>'day_name', x->>'exercise', x->>'day')
                     from jsonb_array_elements((:'at_college')::jsonb -> 'exposures') x),
                'the verdicts are the same in home and college numbers');
select t.assert((select jsonb_agg(x - 'last_top_weight' - 'best_top' order by x->>'day_name', x->>'exercise')
                   from jsonb_array_elements((:'at_home')::jsonb -> 'status') x)
                = (select jsonb_agg(x - 'last_top_weight' - 'best_top' order by x->>'day_name', x->>'exercise')
                     from jsonb_array_elements((:'at_college')::jsonb -> 'status') x),
                'each lift''s status is the same in either gym''s numbers');
