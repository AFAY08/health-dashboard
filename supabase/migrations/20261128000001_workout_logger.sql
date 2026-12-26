-- Workout logger in the dashboard (ADR-015). Sessions logged in the dashboard go into the same
-- workout_sessions / workout_sets rows the sheet ingest writes, so v7, the coach and every page read
-- one set of rows. A dashboard session has no Drive file: source = 'dashboard', raw_file_id null.
--
-- Each set is saved on its own (one call per set), so a dropped connection loses at most the set
-- being typed. "Finish" only stamps the session; its sets are real data from the moment they're saved.
--
-- Until the sheet is retired, a sheet import never overwrites or duplicates a dashboard session.

-- ---------------------------------------------------------------- columns
alter table public.workout_sessions
  add column source text not null default 'sheet' check (source in ('sheet', 'dashboard')),
  add column finished_at timestamptz;
alter table public.workout_sessions alter column raw_file_id drop not null;
alter table public.workout_sessions add constraint workout_sessions_sheet_has_file
  check (source = 'dashboard' or raw_file_id is not null);
-- A sent sheet session is finished by definition.
update public.workout_sessions set finished_at = coalesce(sent_at, source_modified_time) where source = 'sheet';
-- One open dashboard session at a time (a double tap on Start can't make two).
create unique index workout_sessions_one_open on public.workout_sessions (source)
  where source = 'dashboard' and finished_at is null;
create index workout_sessions_day_name_idx on public.workout_sessions (day_name, day);

-- ---------------------------------------------------------------- helpers
-- The program entry for an exercise on a day type in a given program version (payload shape of
-- the sheet's program file: days[].exercises[] with order, sets, unilateral, warmups, rep range, setup).
create function public.program_entry(p_version text, p_day_name text, p_exercise text)
returns jsonb language sql stable set search_path = '' as $$
  select e from public.program_versions p,
         jsonb_array_elements(p.payload->'days') d,
         jsonb_array_elements(d->'exercises') e
   where p.version = p_version and d->>'day' = p_day_name and e->>'name' = p_exercise
   limit 1;
$$;

-- exercise_order the way the sheet sends it: 1..n over the exercises actually logged, in program
-- order. A program reorder therefore changes the logged order, which v7 already reads as an order
-- change (new baseline), exactly as for a sheet session.
create function public.workout_renumber(p_session uuid)
returns void language sql set search_path = '' as $$
  with s as (select program_version, day_name from public.workout_sessions where session_id = p_session),
  ex as (
    select x.exercise,
           dense_rank() over (order by coalesce((public.program_entry(s.program_version, s.day_name, x.exercise)->>'order')::int, 999),
                                       x.exercise) as rk
      from (select distinct exercise from public.workout_sets where session_id = p_session) x, s)
  update public.workout_sets ws set exercise_order = ex.rk
    from ex
   where ws.session_id = p_session and ws.exercise = ex.exercise and ws.exercise_order is distinct from ex.rk;
$$;

-- Same bookkeeping apply_workout_session does for a sheet session.
create function public.workout_touch(p_session uuid)
returns void language plpgsql set search_path = '' as $$
declare s record;
begin
  select * into s from public.workout_sessions where session_id = p_session;
  perform public.workout_renumber(p_session);
  update public.workout_sessions set source_modified_time = now() where session_id = p_session;
  insert into public.exercise_catalog (name, unilateral, first_seen, last_seen)
  select distinct ws.exercise, ws.unilateral, s.day, s.day
    from public.workout_sets ws where ws.session_id = p_session
  on conflict (name) do update set
    unilateral = excluded.unilateral,
    first_seen = least(public.exercise_catalog.first_seen, excluded.first_seen),
    last_seen = greatest(public.exercise_catalog.last_seen, excluded.last_seen);
end;
$$;

-- The dashboard session the owner is changing, locked. Sheet sessions can't be changed here: the
-- sheet would overwrite the change on its next send, and the Drive file stays the record.
create function public.workout_own_session(p_session uuid)
returns public.workout_sessions language plpgsql set search_path = '' as $$
declare s public.workout_sessions;
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  select * into s from public.workout_sessions where session_id = p_session for update;
  if not found then raise exception 'That session no longer exists'; end if;
  if s.source <> 'dashboard' then raise exception 'Sheet sessions can''t be edited here'; end if;
  return s;
end;
$$;

-- ---------------------------------------------------------------- owner actions
create function public.workout_start(p_day date, p_day_name text, p_start_time time default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_version text;
  v_open record;
  v_id uuid := gen_random_uuid();
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if p_day is null or p_day > public.local_today() then raise exception 'Pick today or an earlier day'; end if;
  select version into v_version from public.program_versions order by applied_at desc limit 1;
  if v_version is null then raise exception 'There is no program yet'; end if;
  if not exists (select 1 from public.program_versions p, jsonb_array_elements(p.payload->'days') d
                  where p.version = v_version and d->>'day' = p_day_name) then
    raise exception '% is not a day in the current program', coalesce(p_day_name, 'That');
  end if;

  select session_id, day, day_name into v_open from public.workout_sessions
   where source = 'dashboard' and finished_at is null;
  if found then
    -- A repeated Start for the same workout resumes it instead of failing.
    if v_open.day = p_day and v_open.day_name = p_day_name then return v_open.session_id; end if;
    raise exception 'Finish or delete the open % session first', v_open.day_name;
  end if;
  if exists (select 1 from public.workout_sessions where day = p_day and day_name = p_day_name) then
    raise exception '% on % is already logged. Open it from the list to edit it', p_day_name, to_char(p_day, 'Mon FMDD');
  end if;

  insert into public.workout_sessions (session_id, day, day_name, program_version, session_note, sent_at,
                                       raw_file_id, source_modified_time, start_time, source)
  values (v_id, p_day, p_day_name, v_version, nullif(trim(p_note), ''), now(), null, now(), p_start_time, 'dashboard');
  return v_id;
end;
$$;

create function public.workout_save_set(
  p_session uuid, p_exercise text, p_warmup boolean, p_set int,
  p_weight numeric, p_reps int, p_rir int default null, p_rest_min numeric default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.workout_sessions := public.workout_own_session(p_session);
  e jsonb := public.program_entry(s.program_version, s.day_name, p_exercise);
begin
  if e is null then raise exception '% is not on % in this session''s program', p_exercise, s.day_name; end if;
  if p_set is null or p_set < 1 or p_set > 20 then raise exception 'Set number must be 1-20'; end if;
  if p_weight is null or p_weight < 0 or p_weight > 2000 then raise exception 'Weight must be a number of lb'; end if;
  if p_reps is null or p_reps < 0 or p_reps > 100 then raise exception 'Reps must be a whole number 0-100'; end if;
  if not coalesce(p_warmup, false) and p_rir is null then raise exception 'RIR is required on working sets'; end if;
  if p_rir is not null and (p_rir < 0 or p_rir > 5) then raise exception 'RIR must be 0-5'; end if;
  if p_rest_min is not null and (p_rest_min < 0 or p_rest_min > 30) then raise exception 'Rest must be 0-30 minutes'; end if;

  insert into public.workout_sets (session_id, exercise, exercise_order, set_no, weight, reps, rir, unit,
                                   unilateral, note, is_warmup, rest_min)
  values (p_session, p_exercise, coalesce((e->>'order')::int, 1), p_set, p_weight, p_reps,
          case when coalesce(p_warmup, false) then null else p_rir end, 'lb',
          coalesce((e->>'unilateral')::boolean, false), nullif(trim(p_note), ''), coalesce(p_warmup, false), p_rest_min)
  on conflict (session_id, exercise, is_warmup, set_no) do update set
    weight = excluded.weight, reps = excluded.reps, rir = excluded.rir, note = excluded.note,
    rest_min = excluded.rest_min, unilateral = excluded.unilateral;
  perform public.workout_touch(p_session);
end;
$$;

create function public.workout_delete_set(p_session uuid, p_exercise text, p_warmup boolean, p_set int)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  delete from public.workout_sets
   where session_id = s.session_id and exercise = p_exercise and is_warmup = coalesce(p_warmup, false) and set_no = p_set;
  perform public.workout_touch(p_session);
end;
$$;

create function public.workout_update_session(p_session uuid, p_day date, p_start_time time, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  if p_day is null or p_day > public.local_today() then raise exception 'Pick today or an earlier day'; end if;
  if p_day <> s.day and exists (select 1 from public.workout_sessions
                                 where day = p_day and day_name = s.day_name and session_id <> p_session) then
    raise exception '% on % is already logged', s.day_name, to_char(p_day, 'Mon FMDD');
  end if;
  update public.workout_sessions set day = p_day, start_time = p_start_time, session_note = nullif(trim(p_note), '')
   where session_id = p_session;
  perform public.workout_touch(p_session);
end;
$$;

create function public.workout_finish(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  if not exists (select 1 from public.workout_sets where session_id = p_session and not is_warmup) then
    raise exception 'Log at least one working set before finishing';
  end if;
  if s.finished_at is null then
    update public.workout_sessions set finished_at = now(), sent_at = now() where session_id = p_session;
  end if;
  perform public.workout_touch(p_session);
end;
$$;

-- Deleting a session also clears its data flags (they'd point at nothing).
create function public.workout_delete_session(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  update public.data_flags set cleared_at = now(), cleared_by = 'lifter', clear_note = 'session deleted'
   where session_id = s.session_id and cleared_at is null;
  update public.data_corrections set status = 'rejected', decided_at = now()
   where session_id = s.session_id and status = 'proposed';
  delete from public.workout_sessions where session_id = s.session_id;
end;
$$;

-- ---------------------------------------------------------------- sheet ingest guard
-- Same as migration 13, plus: a sheet file never replaces a dashboard session (same id) and never
-- adds a second session for a day + day type the dashboard already logged. Either way the file is
-- recorded as superseded with a warning, so the Pipeline page shows why it was skipped.
create or replace function public.apply_workout_session(
  p_raw_file_id uuid, p_source_modified timestamptz, p_session jsonb,
  p_warnings jsonb default '[]'::jsonb)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid := (p_session->>'session_id')::uuid;
  v_day date := (p_session->>'date')::date;
  v_existing timestamptz;
begin
  if exists (select 1 from public.workout_sessions w
              where w.source = 'dashboard'
                and (w.session_id = v_id or (w.day = v_day and w.day_name = p_session->>'day'))) then
    update public.raw_files set status = 'superseded', processed_at = now(),
           warnings = p_warnings || jsonb_build_array(format('%s on %s is logged in the dashboard; sheet copy skipped',
                                                             p_session->>'day', v_day))
     where id = p_raw_file_id;
    return 'superseded';
  end if;

  select source_modified_time into v_existing from public.workout_sessions
   where session_id = v_id for update;
  if v_existing is not null and v_existing > p_source_modified then
    update public.raw_files set status = 'superseded', processed_at = now(), warnings = p_warnings
     where id = p_raw_file_id;
    return 'superseded';
  end if;

  insert into public.workout_sessions (session_id, day, day_name, program_version, session_note,
                                       sent_at, raw_file_id, source_modified_time, start_time, source, finished_at)
  values (v_id, v_day, p_session->>'day', p_session->>'program_version',
          nullif(p_session->>'session_note', ''), (p_session->>'sent_at')::timestamptz,
          p_raw_file_id, p_source_modified, nullif(p_session->>'start_time', '')::time,
          'sheet', (p_session->>'sent_at')::timestamptz)
  on conflict (session_id) do update set
    day = excluded.day, day_name = excluded.day_name, program_version = excluded.program_version,
    session_note = excluded.session_note, sent_at = excluded.sent_at,
    raw_file_id = excluded.raw_file_id, source_modified_time = excluded.source_modified_time,
    start_time = excluded.start_time, finished_at = excluded.finished_at;

  delete from public.workout_sets where session_id = v_id;
  insert into public.workout_sets (session_id, exercise, exercise_order, set_no, weight, reps, rir,
                                   unit, unilateral, note, is_warmup, rest_min)
  select v_id, e->>'name', (e->>'order')::int, (s->>'set')::int, (s->>'weight')::numeric,
         (s->>'reps')::int, (s->>'rir')::int, coalesce(s->>'unit', 'lb'),
         coalesce((e->>'unilateral')::boolean, false), nullif(s->>'note', ''),
         coalesce((s->>'warmup')::boolean, false), (s->>'rest_min')::numeric
    from jsonb_array_elements(p_session->'exercises') e,
         jsonb_array_elements(e->'sets') s;

  insert into public.exercise_catalog (name, unilateral, limiter, first_seen, last_seen)
  select e->>'name', coalesce((e->>'unilateral')::boolean, false), nullif(e->>'limiter', ''), v_day, v_day
    from jsonb_array_elements(p_session->'exercises') e
  on conflict (name) do update set
    unilateral = excluded.unilateral,
    limiter = coalesce(excluded.limiter, public.exercise_catalog.limiter),
    first_seen = least(public.exercise_catalog.first_seen, excluded.first_seen),
    last_seen = greatest(public.exercise_catalog.last_seen, excluded.last_seen);

  update public.raw_files set status = 'ingested', processed_at = now(), error = null,
         warnings = p_warnings
   where id = p_raw_file_id;
  return 'ingested';
end;
$$;

-- ---------------------------------------------------------------- grants
revoke execute on function
  public.program_entry(text, text, text),
  public.workout_renumber(uuid),
  public.workout_touch(uuid),
  public.workout_own_session(uuid),
  public.apply_workout_session(uuid, timestamptz, jsonb, jsonb)
from public, anon, authenticated;

revoke execute on function
  public.workout_start(date, text, time, text),
  public.workout_save_set(uuid, text, boolean, int, numeric, int, int, numeric, text),
  public.workout_delete_set(uuid, text, boolean, int),
  public.workout_update_session(uuid, date, time, text),
  public.workout_finish(uuid),
  public.workout_delete_session(uuid)
from public, anon;
grant execute on function
  public.workout_start(date, text, time, text),
  public.workout_save_set(uuid, text, boolean, int, numeric, int, int, numeric, text),
  public.workout_delete_set(uuid, text, boolean, int),
  public.workout_update_session(uuid, date, time, text),
  public.workout_finish(uuid),
  public.workout_delete_session(uuid)
to authenticated;
