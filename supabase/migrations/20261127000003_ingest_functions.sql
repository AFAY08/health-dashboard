-- Ingest functions. Called only by the server with the secret key.
-- Each apply_* runs in one transaction: a file is fully applied or not at all.

-- Register a downloaded file version. Exactly-once key: (drive_file_id, md5).
create or replace function public.register_raw_file(
  p_drive_file_id text, p_md5 text, p_name text, p_kind text,
  p_modified_time timestamptz, p_payload jsonb)
returns table (id uuid, status text, is_new boolean)
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.raw_files (drive_file_id, md5, name, kind, modified_time, payload)
  values (p_drive_file_id, p_md5, p_name, p_kind, p_modified_time, p_payload)
  on conflict (drive_file_id, md5) do nothing
  returning raw_files.id into v_id;

  if v_id is not null then
    return query select v_id, 'pending'::text, true;
  else
    return query select r.id, r.status, false from public.raw_files r
      where r.drive_file_id = p_drive_file_id and r.md5 = p_md5;
  end if;
end;
$$;

-- Claim work. SKIP LOCKED means two overlapping runs never take the same file.
-- A file stuck in 'processing' for 10+ minutes (crashed run) can be reclaimed.
create or replace function public.claim_raw_files(p_limit int default 50)
returns setof public.raw_files
language plpgsql
set search_path = ''
as $$
begin
  return query
  update public.raw_files r
     set status = 'processing', attempts = r.attempts + 1, claimed_at = now()
   where r.id in (
     select x.id from public.raw_files x
      where (x.status in ('pending', 'failed') and x.attempts < 3)
         or (x.status = 'processing' and x.claimed_at < now() - interval '10 minutes' and x.attempts < 3)
      order by x.modified_time
      for update skip locked
      limit p_limit)
  returning r.*;
end;
$$;

create or replace function public.mark_raw_file(p_id uuid, p_status text, p_error text default null)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.raw_files r
     set status = case
                    when p_status = 'failed' and r.attempts >= 3 then 'quarantined'
                    else p_status end,
         error = p_error,
         processed_at = now()
   where r.id = p_id;
end;
$$;

-- Health day. p_metrics: [{metric, value, unit, source}], p_sleep: object or null.
create or replace function public.apply_health_day(
  p_raw_file_id uuid, p_day date, p_source_modified timestamptz,
  p_metrics jsonb, p_sleep jsonb, p_warnings jsonb default '[]'::jsonb)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_existing timestamptz;
begin
  select source_modified_time into v_existing from public.day_coverage where day = p_day for update;
  if v_existing is not null and v_existing > p_source_modified then
    update public.raw_files set status = 'superseded', processed_at = now(), warnings = p_warnings
     where id = p_raw_file_id;
    return 'superseded';
  end if;

  -- unknown metrics are stored and flagged, never fail the file
  insert into public.metric_catalog (metric, display_name, category, expected_unit, is_known)
  select distinct m->>'metric', m->>'metric', 'unknown', m->>'unit', false
    from jsonb_array_elements(p_metrics) m
  on conflict (metric) do nothing;

  delete from public.daily_metrics where day = p_day;
  insert into public.daily_metrics (day, metric, value, unit, source, is_outlier, raw_file_id)
  select p_day, m->>'metric', (m->>'value')::numeric, m->>'unit', nullif(m->>'source', ''),
         ((k.min_value is not null and (m->>'value')::numeric < k.min_value)
           or (k.max_value is not null and (m->>'value')::numeric > k.max_value)),
         p_raw_file_id
    from jsonb_array_elements(p_metrics) m
    join public.metric_catalog k on k.metric = m->>'metric';

  delete from public.sleep_sessions where day = p_day;
  if p_sleep is not null and p_sleep <> 'null'::jsonb then
    insert into public.sleep_sessions (day, in_bed_start, in_bed_end, sleep_start, sleep_end,
      core_hr, deep_hr, rem_hr, awake_hr, in_bed_hr, total_sleep_hr, source, stages_mismatch, raw_file_id)
    values (p_day,
      (p_sleep->>'in_bed_start')::timestamptz, (p_sleep->>'in_bed_end')::timestamptz,
      (p_sleep->>'sleep_start')::timestamptz, (p_sleep->>'sleep_end')::timestamptz,
      (p_sleep->>'core_hr')::numeric, (p_sleep->>'deep_hr')::numeric, (p_sleep->>'rem_hr')::numeric,
      (p_sleep->>'awake_hr')::numeric, (p_sleep->>'in_bed_hr')::numeric,
      (p_sleep->>'total_sleep_hr')::numeric, p_sleep->>'source',
      coalesce((p_sleep->>'stages_mismatch')::boolean, false), p_raw_file_id);
  end if;

  insert into public.day_coverage (day, has_nutrition, has_sleep, has_vitals, has_activity,
                                   metric_count, raw_file_id, source_modified_time, updated_at)
  select p_day,
    exists (select 1 from public.daily_metrics d
             where d.day = p_day and d.metric = 'dietary_energy' and d.value > 0),
    exists (select 1 from public.sleep_sessions s where s.day = p_day),
    exists (select 1 from public.daily_metrics d join public.metric_catalog k using (metric)
             where d.day = p_day and k.category = 'vitals'),
    exists (select 1 from public.daily_metrics d join public.metric_catalog k using (metric)
             where d.day = p_day and k.category = 'activity'),
    (select count(*) from public.daily_metrics d where d.day = p_day),
    p_raw_file_id, p_source_modified, now()
  on conflict (day) do update set
    has_nutrition = excluded.has_nutrition, has_sleep = excluded.has_sleep,
    has_vitals = excluded.has_vitals, has_activity = excluded.has_activity,
    metric_count = excluded.metric_count, raw_file_id = excluded.raw_file_id,
    source_modified_time = excluded.source_modified_time, updated_at = now();

  update public.raw_files set status = 'ingested', processed_at = now(), error = null,
         warnings = p_warnings
   where id = p_raw_file_id;
  return 'ingested';
end;
$$;

-- Workout session. Replaces the whole session by session_id.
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
  select source_modified_time into v_existing from public.workout_sessions
   where session_id = v_id for update;
  if v_existing is not null and v_existing > p_source_modified then
    update public.raw_files set status = 'superseded', processed_at = now(), warnings = p_warnings
     where id = p_raw_file_id;
    return 'superseded';
  end if;

  insert into public.workout_sessions (session_id, day, day_name, program_version, session_note,
                                       sent_at, raw_file_id, source_modified_time)
  values (v_id, v_day, p_session->>'day', p_session->>'program_version',
          nullif(p_session->>'session_note', ''), (p_session->>'sent_at')::timestamptz,
          p_raw_file_id, p_source_modified)
  on conflict (session_id) do update set
    day = excluded.day, day_name = excluded.day_name, program_version = excluded.program_version,
    session_note = excluded.session_note, sent_at = excluded.sent_at,
    raw_file_id = excluded.raw_file_id, source_modified_time = excluded.source_modified_time;

  delete from public.workout_sets where session_id = v_id;
  insert into public.workout_sets (session_id, exercise, exercise_order, set_no, weight, reps, rir,
                                   unit, unilateral, note)
  select v_id, e->>'name', (e->>'order')::int, (s->>'set')::int, (s->>'weight')::numeric,
         (s->>'reps')::int, (s->>'rir')::int, coalesce(s->>'unit', 'lb'),
         coalesce((e->>'unilateral')::boolean, false), nullif(s->>'note', '')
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

create or replace function public.apply_program_version(
  p_raw_file_id uuid, p_program jsonb, p_warnings jsonb default '[]'::jsonb)
returns text
language plpgsql
set search_path = ''
as $$
begin
  insert into public.program_versions (version, applied_at, payload, raw_file_id)
  values (p_program->>'program_version', (p_program->>'applied_at')::timestamptz, p_program, p_raw_file_id)
  on conflict (version) do update set
    applied_at = excluded.applied_at, payload = excluded.payload, raw_file_id = excluded.raw_file_id;

  update public.raw_files set status = 'ingested', processed_at = now(), error = null,
         warnings = p_warnings
   where id = p_raw_file_id;
  return 'ingested';
end;
$$;
