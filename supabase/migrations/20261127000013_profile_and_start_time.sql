-- Lifter profile (context for the analysis) and workout start time. Fill the values in Settings > Profile;
-- the split reads like "Anterior Mon + Thu, Posterior Tue + Fri".

create table public.profile (
  key text primary key,
  label text not null,
  value text not null default '',
  sort int not null,
  updated_at timestamptz not null default now()
);
insert into public.profile (key, label, value, sort) values
  ('age', 'Age', '', 0),
  ('height', 'Height', '', 1),
  ('supplements', 'Daily supplements', '', 2),
  ('training_time', 'Usual training time', '', 3),
  ('pre_workout', 'Before training', '', 4),
  ('schedule', 'Split', '', 5);

alter table public.profile enable row level security;
revoke all on public.profile from anon;
revoke insert, delete, truncate on public.profile from authenticated;
grant update (value, updated_at) on public.profile to authenticated;
create policy owner_read on public.profile for select to authenticated using ((select public.is_owner()));
create policy owner_update on public.profile for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));

alter table public.workout_sessions add column start_time time;

-- Session ingest: keep everything from migration 9, plus start_time.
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
                                       sent_at, raw_file_id, source_modified_time, start_time)
  values (v_id, v_day, p_session->>'day', p_session->>'program_version',
          nullif(p_session->>'session_note', ''), (p_session->>'sent_at')::timestamptz,
          p_raw_file_id, p_source_modified, nullif(p_session->>'start_time', '')::time)
  on conflict (session_id) do update set
    day = excluded.day, day_name = excluded.day_name, program_version = excluded.program_version,
    session_note = excluded.session_note, sent_at = excluded.sent_at,
    raw_file_id = excluded.raw_file_id, source_modified_time = excluded.source_modified_time,
    start_time = excluded.start_time;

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

-- Analysis input = the existing input plus the profile and recent workout start times.
alter function public.get_analysis_input(date) rename to get_analysis_input_core;

create or replace function public.get_analysis_input(p_through date default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select public.get_analysis_input_core(p_through) || jsonb_build_object(
    'profile', (select jsonb_object_agg(p.label, p.value) from public.profile p where p.value <> ''),
    'workout_times', (select jsonb_agg(jsonb_build_object('day', s.day, 'day_name', s.day_name,
                                                          'start_time', to_char(s.start_time, 'HH24:MI'))
                                       order by s.day)
                        from public.workout_sessions s
                       where s.day > coalesce(p_through, public.local_today() - 1) - 28
                         and s.day <= coalesce(p_through, public.local_today() - 1)));
$$;

revoke execute on function public.get_analysis_input(date), public.get_analysis_input_core(date)
  from public, anon, authenticated;
