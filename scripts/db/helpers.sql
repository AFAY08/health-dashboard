-- Shared setup and helpers for scripts/db/*.test.sql (run once by test.sh before the tests).
-- t.sheet / t.program write exactly what the sheet's files would; t.dash types a workout into the dashboard functions.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
update public.app_config set value = 'owner@test' where key = 'owner_email';
-- The synthetic history below predates the live day one (migration 18), which v7 skips; start tracking earlier here.
insert into public.app_config (key, value) values ('day_one', '2000-01-01') on conflict (key) do update set value = excluded.value;

create schema t;
grant usage on schema t to authenticated;

create function t.assert(ok boolean, what text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAIL: %', what; end if;
  raise notice 'ok: %', what;
end $$;

-- Runs p_sql and checks it raises an error containing p_msg.
create function t.raises(p_sql text, p_msg text, what text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    perform t.assert(position(p_msg in sqlerrm) > 0, what || ' (got: ' || sqlerrm || ')');
    return;
  end;
  raise exception 'FAIL: % (no error raised)', what;
end $$;

create function t.as_owner() returns void language sql as $$
  select set_config('request.jwt.claims', '{"email":"owner@test"}', false);
$$;

-- A program file exactly like the sheet's Apply writes.
create function t.program(p_version timestamptz, p_days jsonb) returns void language plpgsql as $$
declare v_raw uuid; v_prog jsonb;
begin
  v_prog := jsonb_build_object('schema_version', 2, 'type', 'program', 'program_version', p_version::text,
                               'applied_at', p_version::text, 'days', p_days);
  insert into public.raw_files (drive_file_id, md5, name, kind, modified_time, payload)
  values (gen_random_uuid()::text, md5(v_prog::text), 'Program.json', 'program', now(), v_prog) returning id into v_raw;
  perform public.apply_program_version(v_raw, v_prog, '[]'::jsonb);
end $$;

-- p_ex: [{"name": .., "sets": [[weight, reps, rir, rest], ..], "warmups": [[weight, reps], ..]}, ..] in the order done.
create function t.sheet(p_day date, p_ex jsonb, p_day_name text default 'Anterior', p_id uuid default gen_random_uuid())
returns text language plpgsql as $$
declare v_raw uuid; v_sess jsonb;
begin
  v_sess := jsonb_build_object(
    'schema_version', 2, 'type', 'session', 'session_id', p_id,
    'program_version', (select version from public.program_versions order by applied_at desc limit 1),
    'date', p_day, 'sent_at', (p_day + time '08:30')::timestamptz, 'day', p_day_name, 'session_note', '',
    'start_time', '07:30',
    'exercises', (select jsonb_agg(jsonb_build_object(
        'name', e->>'name', 'order', i, 'unilateral', false,
        'sets', (select coalesce(jsonb_agg(jsonb_build_object('set', k, 'weight', w->0, 'reps', w->1, 'rir', null,
                                                              'warmup', true, 'rest_min', null, 'note', '')), '[]'::jsonb)
                   from jsonb_array_elements(coalesce(e->'warmups', '[]')) with ordinality wu(w, k))
             || (select jsonb_agg(jsonb_build_object('set', k, 'weight', w->0, 'reps', w->1, 'rir', w->2,
                                                     'warmup', false, 'rest_min', w->3, 'note', ''))
                   from jsonb_array_elements(e->'sets') with ordinality st(w, k))) order by i)
      from jsonb_array_elements(p_ex) with ordinality x(e, i)));
  insert into public.raw_files (drive_file_id, md5, name, kind, modified_time, payload)
  values (gen_random_uuid()::text, md5(v_sess::text), 'Workout.json', 'session', now(), v_sess) returning id into v_raw;
  return public.apply_workout_session(v_raw, now(), v_sess, '[]'::jsonb);
end $$;

-- The same workout typed into the dashboard: one call per set, in the order given, then Finish.
create function t.dash(p_day date, p_ex jsonb, p_day_name text default 'Anterior', p_reverse boolean default false)
returns uuid language plpgsql as $$
declare v_id uuid; e jsonb; w jsonb; k int;
begin
  perform t.as_owner();
  v_id := public.workout_start(p_day, p_day_name, '07:30', null);
  for e in select x from jsonb_array_elements(p_ex) with ordinality a(x, i)
           order by case when p_reverse then -i else i end loop
    k := 0;
    for w in select * from jsonb_array_elements(coalesce(e->'warmups', '[]')) loop
      k := k + 1;
      perform public.workout_save_set(v_id, e->>'name', true, k, (w->>0)::numeric, (w->>1)::int, null, null, null);
    end loop;
    k := 0;
    for w in select * from jsonb_array_elements(e->'sets') loop
      k := k + 1;
      perform public.workout_save_set(v_id, e->>'name', false, k, (w->>0)::numeric, (w->>1)::int,
                                      (w->>2)::int, (w->>3)::numeric, null);
    end loop;
  end loop;
  perform public.workout_finish(v_id);
  return v_id;
end $$;

-- Everything v7 decides, without ids (sheet and dashboard sessions have different ids).
create function t.v7() returns jsonb language sql as $$
  select jsonb_build_object(
    'exposures', (select jsonb_agg(to_jsonb(x) - 'session_id' order by x.day_name, x.exercise, x.day) from public.v7_exposures(null) x),
    'status', (select jsonb_agg(to_jsonb(m) order by m.day_name, m.exercise) from public.v7_movement_status(null) m),
    'muscles', (select jsonb_agg(to_jsonb(m) order by m.muscle) from public.v7_muscles(null) m),
    'stalls', (select jsonb_agg(to_jsonb(c) order by c.day_name, c.exercise) from public.v7_stall_cards(null) c),
    'summary', (select jsonb_agg(to_jsonb(s) - 'session_id' order by s.day, s.exercise) from public.exercise_session_summary s));
$$;

create function t.seed_program() returns void language sql as $$
  select t.program(now() - interval '60 days', '[
    {"day": "Anterior", "exercises": [
      {"name": "Bench", "order": 1, "sets": 2, "unilateral": false, "warmups": 1, "rep_min": 3, "rep_max": 8},
      {"name": "Barbell Squat", "order": 2, "sets": 2, "unilateral": false, "warmups": 0, "rep_min": 3, "rep_max": 8, "setup": "(5)"},
      {"name": "Low to High Cable Fly", "order": 3, "sets": 2, "unilateral": false, "warmups": 0, "rep_min": 3, "rep_max": 8}]},
    {"day": "Posterior", "exercises": [
      {"name": "Lat Pulldown", "order": 1, "sets": 2, "unilateral": false, "warmups": 0, "rep_min": 3, "rep_max": 8}]}]'::jsonb);
$$;

-- Ten Anterior sessions: Bench climbs, Squat flat (a stall), Fly tops the range and moves up.
-- Session 6 skips Squat, so Fly is done 2nd that day (an order change, as the sheet would send it).
create table t.workouts (n int primary key, day_offset int, ex jsonb);
insert into t.workouts values
  (1, -40, '[{"name":"Bench","warmups":[[135,8]],"sets":[[185,5,2,3],[185,4,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,6,1,2],[20,5,1,2]]}]'),
  (2, -36, '[{"name":"Bench","warmups":[[135,8]],"sets":[[185,6,2,3],[185,5,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,7,1,2],[20,6,1,2]]}]'),
  (3, -33, '[{"name":"Bench","warmups":[[135,8]],"sets":[[190,4,2,3],[190,4,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,7,1,2],[20,7,1,2]]}]'),
  (4, -29, '[{"name":"Bench","warmups":[[135,8]],"sets":[[190,5,2,3],[190,4,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,8,1,2],[20,7,1,2]]}]'),
  (5, -26, '[{"name":"Bench","warmups":[[135,8]],"sets":[[190,6,2,3],[190,5,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[20,8,1,2],[20,8,1,2]]}]'),
  (6, -22, '[{"name":"Bench","warmups":[[135,8]],"sets":[[195,4,2,3],[195,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[22.5,6,1,2],[22.5,5,1,2]]}]'),
  (7, -19, '[{"name":"Bench","warmups":[[135,8]],"sets":[[195,5,2,3],[195,4,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[22.5,7,1,2],[22.5,6,1,2]]}]'),
  (8, -15, '[{"name":"Bench","warmups":[[135,8]],"sets":[[195,6,2,3],[195,5,1,6]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[22.5,8,1,2],[22.5,7,1,2]]}]'),
  (9, -12, '[{"name":"Bench","warmups":[[135,8]],"sets":[[200,4,2,3],[200,4,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[22.5,8,1,2],[22.5,8,1,2]]}]'),
  (10, -8, '[{"name":"Bench","warmups":[[135,8]],"sets":[[200,5,2,3],[200,4,1,3]]},{"name":"Barbell Squat","sets":[[225,5,2,3],[225,4,1,3]]},{"name":"Low to High Cable Fly","sets":[[25,6,1,2],[25,5,1,2]]}]');

