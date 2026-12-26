-- Program editor (migration 20261128000002). Run by scripts/db/test.sh after helpers.sql.
-- 1. Equivalence: a program change saved in the dashboard, with sessions logged in the dashboard,
--    gives v7 the same verdicts as the same change applied and sent from the sheet (incl. the
--    exercise-order change it causes).
-- 2. Every save is a new version; old versions never change; the next-session program (v7_program_as_of)
--    and new sessions use the new version.
-- 3. Setup changes the lifter marks real become movement events; unmarked edits don't.
-- 4. Validation, permissions, and the sheet program guard.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- v2: Fly moves ahead of Squat, Bench gets a 3rd set, Squat's setup changes. The same array is a
-- sheet program file's days (with order/rep range) and the editor's input (order = position).
create function t.v2(p_squat_setup text default '(6)') returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('day', 'Anterior', 'exercises', jsonb_build_array(
      jsonb_build_object('name', 'Bench', 'order', 1, 'sets', 3, 'unilateral', false, 'warmups', 1, 'rep_min', 3, 'rep_max', 8),
      jsonb_build_object('name', 'Low to High Cable Fly', 'order', 2, 'sets', 2, 'unilateral', false, 'warmups', 0, 'rep_min', 3, 'rep_max', 8),
      jsonb_build_object('name', 'Barbell Squat', 'order', 3, 'sets', 2, 'unilateral', false, 'warmups', 0, 'rep_min', 3, 'rep_max', 8, 'setup', p_squat_setup))),
    jsonb_build_object('day', 'Posterior', 'exercises', jsonb_build_array(
      jsonb_build_object('name', 'Lat Pulldown', 'order', 1, 'sets', 2, 'unilateral', false, 'warmups', 0, 'rep_min', 3, 'rep_max', 8))));
$$;

-- Workouts 7-10 done in the v2 order (Bench, Fly, Squat).
create function t.reordered(p_ex jsonb) returns jsonb language sql as $$
  select jsonb_agg(e order by case e->>'name' when 'Bench' then 1 when 'Low to High Cable Fly' then 2 else 3 end)
    from jsonb_array_elements(p_ex) e;
$$;

create function t.v7_program() returns jsonb language sql as $$
  select jsonb_agg(to_jsonb(p) - 'version' order by p.day_name, p.ex_order) from public.v7_program_as_of(null) p;
$$;

-- ---------------------------------------------------------------- 1. equivalence
begin;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n <= 6 order by n;
select t.program(now() - interval '1 second', t.v2());
select t.sheet(public.local_today() + day_offset, t.reordered(ex)) from t.workouts where n > 6 order by n;
select t.v7()::text as sheet_v7, t.v7_program()::text as sheet_prog \gset
rollback;

begin;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n <= 6 order by n;
select t.as_owner();
select public.program_save(t.v2());
select t.dash(public.local_today() + day_offset, t.reordered(ex)) from t.workouts where n > 6 order by n;
select t.v7()::text as dash_v7, t.v7_program()::text as dash_prog \gset
select t.assert((select count(*) from public.workout_sessions s join public.program_versions p on p.version = s.program_version
                  where s.source = 'dashboard' and p.source = 'dashboard') = 4, 'new sessions use the dashboard version');
rollback;

select t.assert((:'sheet_prog')::jsonb = (:'dash_prog')::jsonb, 'next-session program identical (v7_program_as_of)');
select t.assert((:'sheet_v7')::jsonb -> 'exposures' = (:'dash_v7')::jsonb -> 'exposures', 'v7 exposures identical after a program change');
select t.assert((:'sheet_v7')::jsonb -> 'status' = (:'dash_v7')::jsonb -> 'status', 'v7 statuses identical after a program change');
select t.assert((:'sheet_v7')::jsonb -> 'muscles' = (:'dash_v7')::jsonb -> 'muscles', 'v7 volume identical after a program change');
select t.assert((:'sheet_v7')::jsonb -> 'stalls' = (:'dash_v7')::jsonb -> 'stalls', 'v7 stall cards identical after a program change');
-- A program reorder restarts nothing (ADR-095): Squat's first exposure in its new slot (3rd, was 2nd) keeps its baseline.
select t.assert((select (x->>'k_baseline')::int > 1 and (x->>'ex_order')::int = 3 and (x->>'k_groove')::int > 1
                   from jsonb_array_elements((:'dash_v7')::jsonb -> 'exposures') x
                  where x->>'exercise' = 'Barbell Squat' and (x->>'day')::date = public.local_today() - 19),
                'a program reorder keeps Squat''s baseline and grooved count');
select t.assert((select (p->>'sets')::int = 3 from jsonb_array_elements((:'dash_prog')::jsonb) p where p->>'exercise' = 'Bench'),
                'next-session program has Bench at 3 sets');

-- ---------------------------------------------------------------- 2-4. versions, setup changes, validation, guard
begin;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts where n <= 6 order by n;
select version as v1, md5(payload::text) as v1_md5 from public.program_versions \gset
select t.as_owner();
select public.program_save(t.v2('(6)'), '[{"day": "Anterior", "name": "Barbell Squat"}]') as v2 \gset
select t.assert((select count(*) from public.program_versions) = 2, 'a save adds a version');
select t.assert((select md5(payload::text) from public.program_versions where version = :'v1') = :'v1_md5', 'the old version is untouched');
select t.assert((select source = 'dashboard' and raw_file_id is null and payload->>'program_version' = version
                        and payload->>'applied_at' = version and payload->>'type' = 'program' and (payload->>'schema_version')::int = 2
                   from public.program_versions where version = :'v2'), 'payload has the sheet''s shape');
select t.assert(:'v2' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$', 'version looks like the sheet''s (local time with offset)');
select t.assert((select (payload->'days'->0->'exercises'->2) = '{"name": "Barbell Squat", "order": 3, "sets": 2, "unilateral": false, "warmups": 0, "rep_min": 3, "rep_max": 8, "setup": "(6)"}'::jsonb
                   from public.program_versions where version = :'v2'), 'exercise entry keys match the sheet');
select t.assert((select count(*) from public.movement_events where kind = 'setup_change' and exercise = 'Barbell Squat'
                    and day_name = 'Anterior' and day = public.local_today() and note like 'Setup (5) → (6)%') = 1, 'marked setup edit logs a setup change');
-- A logged exposure after it restarts the best, not the grooved count (ADR-095: a setup change isn't a form reset).
select t.dash(public.local_today(), t.reordered((select ex from t.workouts where n = 7)));
select t.assert((select k_groove > 1 and k_baseline = 1 from public.v7_exposures(null)
                  where exercise = 'Barbell Squat' and day = public.local_today()), 'v7 restarts Squat''s baseline, not its grooved count');
select t.assert((select k_groove > 1 from public.v7_exposures(null)
                  where exercise = 'Bench' and day = public.local_today()), 'other lifts keep their grooved count');
-- An unmarked setup edit (a typo fix) changes the text only. (Versions are per second: wait one.)
select pg_sleep(1.1);
select public.program_save(t.v2('(6) wide'));
select t.assert((select count(*) from public.movement_events) = 1, 'unmarked setup edit logs nothing');
-- Squat was trained today, so a real change logged now applies from the next exposure.
select pg_sleep(1.1);
select public.program_save(t.v2('(7)'), '[{"day": "Anterior", "name": "Barbell Squat"}]');
select t.assert((select max(day) from public.movement_events) = public.local_today() + 1, 'change after today''s session starts tomorrow');
select t.raises($$select public.program_save(t.v2('(7)'))$$, 'Nothing changed', 'saving the same program is refused');
select t.raises($$select public.program_save('[]')$$, 'at least one day type', 'empty program refused');
select t.raises($$select public.program_save('[{"day": "Anterior", "exercises": [{"name": "Bench", "sets": 2}, {"name": "Bench", "sets": 3}]}]')$$,
                'Bench is on Anterior twice', 'duplicate exercise refused');
select t.raises($$select public.program_save('[{"day": "Anterior", "exercises": [{"name": "Bench", "sets": 0}]}]')$$, 'sets must be 1-20', 'sets range');
select t.raises($$select public.program_save('[{"day": "Anterior", "exercises": [{"name": "Bench", "sets": 2, "warmups": 11}]}]')$$, 'warmups must be 0-10', 'warmups range');
select t.raises($$select public.program_save('[{"day": "Anterior", "exercises": []}]')$$, 'Anterior has no exercises', 'empty day refused');
select t.raises($$select public.program_save('[{"day": " ", "exercises": [{"name": "Bench", "sets": 2}]}]')$$, 'needs a name', 'unnamed day refused');
select set_config('request.jwt.claims', '{"email":"someone@else"}', false);
select t.raises($$select public.program_save(t.v2('(9)'))$$, 'not authorized', 'non-owner cannot save');
select t.as_owner();
-- Sheet guard: once the dashboard owns the program, a sheet Apply doesn't change it.
select version as cur from public.program_versions order by applied_at desc limit 1 \gset
select t.program(now() + interval '1 minute', t.v2('(sheet)'));
select t.assert((select version from public.program_versions order by applied_at desc limit 1) = :'cur', 'sheet Apply does not replace the dashboard program');
select t.assert((select count(*) from public.raw_files r where r.kind = 'program' and r.status = 'superseded'
                    and r.warnings::text like '%edited in the dashboard%') = 1, 'the skipped program file says why');
set role authenticated;
select t.raises($$insert into public.program_versions (version, applied_at, payload, source) values ('x', now(), '{}', 'dashboard')$$,
                'permission denied', 'authenticated cannot write program versions directly');
reset role;
rollback;
