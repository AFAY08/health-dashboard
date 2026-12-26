-- ADR-054 follow-up: a typed start time beats the clock (as everywhere else), so session_started prefers start_time.
create or replace view public.workout_set_metrics with (security_invoker = true) as
select
  ws.session_id, s.day, s.day_name, ws.exercise, ws.exercise_order, ws.set_no,
  ws.weight, ws.reps, ws.rir, ws.unilateral, ws.note,
  ws.weight * ws.reps * (case when ws.unilateral then 2 else 1 end) as tonnage,
  round(ws.weight * (1 + (ws.reps + coalesce(ws.rir, 0)) / 30.0), 1) as e1rm,
  ws.is_warmup, ws.rest_min,
  coalesce((s.day + s.start_time) at time zone 'America/New_York', s.started_at) as session_started
from public.workout_sets ws
join public.workout_sessions s on s.session_id = ws.session_id;
