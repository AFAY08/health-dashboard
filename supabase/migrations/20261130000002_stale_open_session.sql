-- Lifting at any time (ADR-027): a dashboard session left open on an earlier day (Submit never
-- tapped) no longer blocks the next workout. Starting a new session finishes the stale one when it
-- has working sets (its clock isn't trusted past 10 hours, as in workout_finish), and still refuses
-- with the usual message when it has none (nothing to keep; the lifter deletes it).
-- Same signature and behaviour otherwise (create or replace; nothing dropped).
create or replace function public.workout_start(p_day date, p_day_name text, p_start_time time default null, p_note text default null)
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
    if v_open.day = p_day and v_open.day_name = p_day_name then return v_open.session_id; end if;
    -- Left open on an earlier day with sets logged: it happened; finish it and carry on.
    if v_open.day < public.local_today()
       and exists (select 1 from public.workout_sets where session_id = v_open.session_id and not is_warmup) then
      update public.workout_sessions
         set finished_at = now(), sent_at = now(),
             duration_min = coalesce(duration_min, case
               when started_at is not null and extract(epoch from now() - started_at) / 60 between 0.1 and 600
               then round((extract(epoch from now() - started_at) / 60)::numeric, 1) end)
       where session_id = v_open.session_id;
      perform public.workout_touch(v_open.session_id);
    else
      raise exception 'Finish or delete the open % session first', v_open.day_name;
    end if;
  end if;
  if exists (select 1 from public.workout_sessions where day = p_day and day_name = p_day_name) then
    raise exception '% on % is already logged. Open it from the list to edit it', p_day_name, to_char(p_day, 'Mon FMDD');
  end if;

  insert into public.workout_sessions (session_id, day, day_name, program_version, session_note, sent_at,
                                       raw_file_id, source_modified_time, start_time, source, started_at)
  values (v_id, p_day, p_day_name, v_version, nullif(trim(p_note), ''), now(), null, now(), p_start_time, 'dashboard',
          case when p_day = public.local_today() then now() end);
  return v_id;
end;
$$;
