-- Program editor in the dashboard (ADR-015, phase 2). Every save writes a NEW program_versions row
-- with the same payload the sheet's Apply writes; no version is ever edited, because v7 judges
-- comparability against the program in force at the time (v7_program_as_of, rep ranges by version).
--
-- Comparability, the same way v7 sees sheet versions:
--   * exercise order: sessions logged after the save follow the new order (workout_renumber), and
--     v7 reads the changed logged order as an order change (new baseline). Nothing to add here.
--   * setup: v7 only knows a setup change through movement_events (it never read setup text from
--     sheet files either). When the lifter marks an edited setup as a real change, the save logs a
--     'setup_change' event, which v7 already treats as a new baseline and a grooved-count restart.
--
-- Once a dashboard version exists the dashboard owns the program: a later sheet Apply is recorded
-- as superseded instead of becoming the current program.

-- ---------------------------------------------------------------- columns
alter table public.program_versions
  add column source text not null default 'sheet' check (source in ('sheet', 'dashboard'));
alter table public.program_versions alter column raw_file_id drop not null;
alter table public.program_versions add constraint program_versions_sheet_has_file
  check (source = 'dashboard' or raw_file_id is not null);

-- ---------------------------------------------------------------- save
-- p_days: [{day, exercises: [{name, sets, warmups, unilateral, setup}]}], both lists in the order wanted.
-- p_setup_changes: [{day, name}] whose setup edit is a real change (logged as a movement event).
-- Returns the new version.
create function public.program_save(p_days jsonb, p_setup_changes jsonb default '[]'::jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_tz text := (select value from public.app_config where key = 'timezone');
  v_now timestamptz := date_trunc('second', clock_timestamp());
  v_local timestamp := v_now at time zone v_tz;
  v_off interval := v_local - (v_now at time zone 'UTC');
  v_version text := to_char(v_local, 'YYYY-MM-DD"T"HH24:MI:SS')
                    || case when v_off < interval '0' then '-' else '+' end
                    || to_char(abs(extract(epoch from v_off))::int / 3600, 'FM00') || ':'
                    || to_char(abs(extract(epoch from v_off))::int % 3600 / 60, 'FM00');
  v_prev record;
  v_days jsonb := '[]'::jsonb;
  d jsonb; e jsonb; ex jsonb; c jsonb;
  v_day text; v_name text; v_sets int; v_warm int; v_setup text; v_old text; v_event_day date;
  v_seen_days text[] := '{}'; v_seen_ex text[];
  i int;
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if jsonb_typeof(p_days) is distinct from 'array' or jsonb_array_length(p_days) = 0 then
    raise exception 'The program needs at least one day type';
  end if;

  for d in select x from jsonb_array_elements(p_days) x loop
    v_day := trim(coalesce(d->>'day', ''));
    if v_day = '' then raise exception 'Every day type needs a name'; end if;
    if v_day = any(v_seen_days) then raise exception '% is listed twice', v_day; end if;
    v_seen_days := v_seen_days || v_day;
    if jsonb_typeof(d->'exercises') is distinct from 'array' or jsonb_array_length(d->'exercises') = 0 then
      raise exception '% has no exercises', v_day;
    end if;
    ex := '[]'::jsonb; v_seen_ex := '{}'; i := 0;
    for e in select x from jsonb_array_elements(d->'exercises') x loop
      i := i + 1;
      v_name := trim(coalesce(e->>'name', ''));
      if v_name = '' then raise exception '% exercise % has no name', v_day, i; end if;
      if v_name = any(v_seen_ex) then raise exception '% is on % twice', v_name, v_day; end if;
      v_seen_ex := v_seen_ex || v_name;
      v_sets := (e->>'sets')::int;
      if v_sets is null or v_sets < 1 or v_sets > 20 then raise exception '%: sets must be 1-20', v_name; end if;
      v_warm := coalesce((e->>'warmups')::int, 0);
      if v_warm < 0 or v_warm > 10 then raise exception '%: warmups must be 0-10', v_name; end if;
      v_setup := nullif(trim(coalesce(e->>'setup', '')), '');
      if length(v_setup) > 500 then raise exception '%: setup is too long', v_name; end if;
      -- Same keys as the sheet's program file. Rep range is 3-8 for everything (owner's rule).
      ex := ex || jsonb_strip_nulls(jsonb_build_object(
        'name', v_name, 'order', i, 'sets', v_sets, 'unilateral', coalesce((e->>'unilateral')::boolean, false),
        'warmups', v_warm, 'rep_min', 3, 'rep_max', 8, 'setup', v_setup));
    end loop;
    v_days := v_days || jsonb_build_object('day', v_day, 'exercises', ex);
  end loop;

  select version, payload into v_prev from public.program_versions order by applied_at desc limit 1;
  if v_prev.payload->'days' = v_days then raise exception 'Nothing changed'; end if;
  if exists (select 1 from public.program_versions where version = v_version) then
    raise exception 'Saved a moment ago. Try again in a second';
  end if;

  insert into public.program_versions (version, applied_at, payload, raw_file_id, source)
  values (v_version, v_now,
          jsonb_build_object('schema_version', 2, 'type', 'program', 'program_version', v_version,
                             'applied_at', v_version, 'days', v_days),
          null, 'dashboard');

  -- Real setup changes start a new baseline from the next exposure: today, or tomorrow when that
  -- exercise was already trained today on that day type.
  for c in select x from jsonb_array_elements(coalesce(p_setup_changes, '[]'::jsonb)) x loop
    v_day := c->>'day'; v_name := c->>'name';
    v_old := nullif(public.program_entry(v_prev.version, v_day, v_name)->>'setup', '');
    v_setup := nullif(public.program_entry(v_version, v_day, v_name)->>'setup', '');
    continue when public.program_entry(v_prev.version, v_day, v_name) is null
               or public.program_entry(v_version, v_day, v_name) is null
               or v_old is not distinct from v_setup;
    v_event_day := public.local_today();
    if exists (select 1 from public.workout_sessions s join public.workout_sets ws on ws.session_id = s.session_id
                where s.day = v_event_day and s.day_name = v_day and ws.exercise = v_name) then
      v_event_day := v_event_day + 1;
    end if;
    insert into public.movement_events (day, day_name, exercise, kind, note)
    values (v_event_day, v_day, v_name, 'setup_change',
            format('Setup %s → %s (program editor)', coalesce(v_old, '(none)'), coalesce(v_setup, '(none)')));
  end loop;
  return v_version;
end;
$$;

-- ---------------------------------------------------------------- sheet program guard
-- Same as migration 3, plus: after the first dashboard save the sheet's Apply no longer changes the
-- program (recorded as superseded with a warning, shown on the Pipeline page).
create or replace function public.apply_program_version(
  p_raw_file_id uuid, p_program jsonb, p_warnings jsonb default '[]'::jsonb)
returns text
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.program_versions where source = 'dashboard') then
    update public.raw_files set status = 'superseded', processed_at = now(),
           warnings = p_warnings || jsonb_build_array('The program is edited in the dashboard; sheet program skipped')
     where id = p_raw_file_id;
    return 'superseded';
  end if;

  insert into public.program_versions (version, applied_at, payload, raw_file_id, source)
  values (p_program->>'program_version', (p_program->>'applied_at')::timestamptz, p_program, p_raw_file_id, 'sheet')
  on conflict (version) do update set
    applied_at = excluded.applied_at, payload = excluded.payload, raw_file_id = excluded.raw_file_id
  where public.program_versions.source = 'sheet';

  update public.raw_files set status = 'ingested', processed_at = now(), error = null,
         warnings = p_warnings
   where id = p_raw_file_id;
  return 'ingested';
end;
$$;

-- ---------------------------------------------------------------- grants
revoke execute on function public.apply_program_version(uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.program_save(jsonb, jsonb) from public, anon;
grant execute on function public.program_save(jsonb, jsonb) to authenticated;
