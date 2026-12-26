-- 1. One-time exercise order for a single dashboard session (the program never changes).
--    `exercise_sequence` = the order the lifter is doing this session's exercises in, or null for
--    program order. workout_sets.exercise_order stays the PROGRAM position (workout_renumber), so v7
--    never sees an order change and never resets a baseline for a one-off. Instead every exercise
--    whose preceding exercises differ from the program's (different fatigue going in) gets a
--    'not_comparable' data flag for this session: it counts as training but is never judged, and
--    the next normal session is compared with the last normal one (ADR-026).
-- 2. Renamed exercises keep their muscle credits: exercise_carry_credits copies the old name's
--    Part 4 ledger rows to the new name (provisional) when the new name has none.
-- Additive only: a new nullable column and new functions.

alter table public.workout_sessions add column if not exists exercise_sequence text[];

-- The note that marks this mechanism's flags (so restoring program order clears exactly them).
create or replace function public.session_order_flag_note() returns text language sql immutable set search_path = '' as $$
  select 'Done out of program order this session (one-time reorder in the logger)'::text
$$;

-- Flags the exercises a session's one-time order moved; clears ones it no longer moves.
create or replace function public.workout_sync_order_flags(p_session uuid)
returns void language plpgsql set search_path = '' as $$
declare
  s public.workout_sessions;
  prog text[];
  moved text[] := '{}';
  x text; i int; j int;
begin
  select * into s from public.workout_sessions where session_id = p_session;
  select coalesce(array_agg(e->>'name' order by (e->>'order')::int), '{}') into prog
    from public.program_versions p, jsonb_array_elements(p.payload->'days') d, jsonb_array_elements(d->'exercises') e
   where p.version = s.program_version and d->>'day' = s.day_name;
  if s.exercise_sequence is not null then
    foreach x in array s.exercise_sequence loop
      i := array_position(s.exercise_sequence, x);
      j := array_position(prog, x);
      -- Moved = the set of exercises done before it differs from the program's.
      if (select coalesce(array_agg(y order by y), '{}') from unnest(s.exercise_sequence[1:i-1]) y)
         is distinct from (select coalesce(array_agg(y order by y), '{}') from unnest(prog[1:j-1]) y) then
        moved := moved || x;
      end if;
    end loop;
  end if;
  update public.data_flags f set cleared_at = now(), cleared_by = 'lifter', clear_note = 'Back in program order'
   where f.session_id = p_session and f.scope = 'exercise' and f.cleared_at is null
     and f.note = public.session_order_flag_note() and not (f.exercise = any (moved));
  insert into public.data_flags (scope, session_id, exercise, kind, effect, note, source)
  select 'exercise', p_session, m, 'other', 'not_comparable', public.session_order_flag_note(), 'lifter'
    from unnest(moved) m
   where not exists (select 1 from public.data_flags f where f.session_id = p_session and f.exercise = m
                       and f.cleared_at is null and f.note = public.session_order_flag_note());
end $$;

-- Owner-only: set (or with null / program order, clear) this session's one-time order.
create or replace function public.workout_set_order(p_session uuid, p_order text[])
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.workout_sessions := public.workout_own_session(p_session);
  prog text[];
begin
  select coalesce(array_agg(e->>'name' order by (e->>'order')::int), '{}') into prog
    from public.program_versions p, jsonb_array_elements(p.payload->'days') d, jsonb_array_elements(d->'exercises') e
   where p.version = s.program_version and d->>'day' = s.day_name;
  if p_order is not null then
    if cardinality(p_order) <> cardinality(prog)
       or (select array_agg(x order by x) from unnest(p_order) x) is distinct from (select array_agg(x order by x) from unnest(prog) x) then
      raise exception 'The new order must list exactly this session''s % exercises', s.day_name;
    end if;
    if p_order = prog then p_order := null; end if;
  end if;
  update public.workout_sessions set exercise_sequence = p_order where session_id = p_session;
  perform public.workout_sync_order_flags(p_session);
end $$;

-- Owner-only: a renamed exercise keeps its muscle credits (provisional) unless the new name already has some.
create or replace function public.exercise_carry_credits(p_from text, p_to text)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if p_from is null or p_to is null or p_from = p_to then return 0; end if;
  if exists (select 1 from public.exercise_muscle_credits where exercise = p_to) then return 0; end if;
  insert into public.exercise_muscle_credits (exercise, muscle, role, credit, status, source, note)
  select p_to, muscle, role, credit, 'provisional', 'renamed',
         format('Carried from %s when it was renamed to %s (%s). Confirm or adjust.', p_from, p_to, public.local_today())
    from public.exercise_muscle_credits where exercise = p_from;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.workout_sync_order_flags(uuid) from public, anon, authenticated;
revoke execute on function public.workout_set_order(uuid, text[]) from public, anon;
grant execute on function public.workout_set_order(uuid, text[]) to authenticated;
revoke execute on function public.exercise_carry_credits(text, text) from public, anon;
grant execute on function public.exercise_carry_credits(text, text) to authenticated;
