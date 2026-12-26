-- Refine brief Part 3 (ADR-054): gym leftovers. Additive only.
-- 1. A finished session keeps the Try numbers its logger showed (saved at Submit).
alter table public.workout_sessions add column if not exists tries_shown jsonb;

create or replace function public.workout_save_tries(p_session uuid, p_tries jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  if p_tries is null or jsonb_typeof(p_tries) <> 'object' then raise exception 'Try numbers must be an object by exercise'; end if;
  -- Only while open: what Submit saw is what the logger showed; a finished session keeps its first copy.
  if s.finished_at is null then
    update public.workout_sessions set tries_shown = p_tries where session_id = p_session;
  end if;
end;
$$;
revoke all on function public.workout_save_tries(uuid, jsonb) from public, anon;
grant execute on function public.workout_save_tries(uuid, jsonb) to authenticated;

-- 2. Two sessions on one day keep their order: the session's start, appended to the set view.
create or replace view public.workout_set_metrics with (security_invoker = true) as
select
  ws.session_id, s.day, s.day_name, ws.exercise, ws.exercise_order, ws.set_no,
  ws.weight, ws.reps, ws.rir, ws.unilateral, ws.note,
  ws.weight * ws.reps * (case when ws.unilateral then 2 else 1 end) as tonnage,
  round(ws.weight * (1 + (ws.reps + coalesce(ws.rir, 0)) / 30.0), 1) as e1rm,
  ws.is_warmup, ws.rest_min,
  coalesce(s.started_at, (s.day + s.start_time) at time zone 'America/New_York') as session_started
from public.workout_sets ws
join public.workout_sessions s on s.session_id = ws.session_id;

-- 3. The rollups' session minutes follow the 120-minute rule (sessionMinutes in src/lib/workout.ts):
--    over 120 or not positive reads as not timed. Patched in place so the rest of each function is untouched.
do $$
declare def text; was text;
begin
  def := pg_get_functiondef('public.coach_rollups(date)'::regprocedure); was := def;
  def := replace(def, 'ss as (select s.session_id, s.day, s.duration_min from',
    'ss as (select s.session_id, s.day, case when s.duration_min > 0 and s.duration_min <= 120 then s.duration_min end as duration_min from');
  if def = was then raise exception 'coach_rollups: session minutes not found'; end if;
  execute def;
  def := pg_get_functiondef('public.coach_days(date,date)'::regprocedure); was := def;
  def := replace(def, '''duration_min'', s.duration_min,',
    '''duration_min'', case when s.duration_min > 0 and s.duration_min <= 120 then s.duration_min end,');
  if def = was then raise exception 'coach_days: session minutes not found'; end if;
  execute def;
end $$;
