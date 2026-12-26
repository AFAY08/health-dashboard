-- Sets not done (ADR-097): a set there was no time for comes off that session without changing the program.
--
-- `workout_sessions.dropped_sets` = { exercise: how many of the program's working sets were not done
-- this session }. The program (its version and set counts) never changes; nothing else reads this
-- column: v7, the Try engine and every rollup read the sets that were saved, as before. The logger
-- shows the session's sets as the program's minus these (never fewer than the sets saved).
-- Additive: a new column with a default and a new function.

alter table public.workout_sessions add column if not exists dropped_sets jsonb not null default '{}'::jsonb;
do $$ begin
  alter table public.workout_sessions add constraint workout_sessions_dropped_sets_object check (jsonb_typeof(dropped_sets) = 'object');
exception when duplicate_object then null; end $$;

-- Take one unfinished set of an exercise off this session (p_drop), or put them all back (not p_drop).
-- Only a set that was never saved can come off: at least one set must be saved (else Skip the lift),
-- and the sets left can't go under the sets saved. Returns the exercise's sets not done after the call.
create or replace function public.workout_drop_set(p_session uuid, p_exercise text, p_drop boolean default true)
returns int language plpgsql security definer set search_path = '' as $$
declare
  s public.workout_sessions := public.workout_own_session(p_session);
  e jsonb := public.program_entry(s.program_version, s.day_name, p_exercise);
  planned int := coalesce((e->>'sets')::int, 0);
  cur int := coalesce((s.dropped_sets->>p_exercise)::int, 0);
  done int;
begin
  if e is null then raise exception '% is not on % in this session''s program', p_exercise, s.day_name; end if;
  if not coalesce(p_drop, true) then
    update public.workout_sessions set dropped_sets = dropped_sets - p_exercise where session_id = p_session;
    return 0;
  end if;
  select count(*) into done from public.workout_sets
   where session_id = p_session and exercise = p_exercise and not is_warmup;
  if done = 0 then raise exception 'Nothing saved on % yet: Skip it if you didn''t do it', p_exercise; end if;
  if planned - cur - 1 < done then raise exception 'Every set left on % is saved. Delete a set to take it off', p_exercise; end if;
  update public.workout_sessions set dropped_sets = dropped_sets || jsonb_build_object(p_exercise, cur + 1)
   where session_id = p_session;
  return cur + 1;
end;
$$;

revoke execute on function public.workout_drop_set(uuid, text, boolean) from public, anon;
grant execute on function public.workout_drop_set(uuid, text, boolean) to authenticated;
