-- RIR in half steps (0, 0.5, 1, 1.5 ... 5): workout_sets.rir becomes numeric. The two views that
-- read it are rebuilt unchanged (same definitions as the live project). v7 never reads RIR; the
-- coach's "0-1 RIR" effort rule (rir <= 1) is unchanged, so 1.5 counts as off target.

drop view public.exercise_session_summary;
drop view public.workout_set_metrics;

alter table public.workout_sets drop constraint workout_sets_rir_check;
alter table public.workout_sets alter column rir type numeric(2,1);
alter table public.workout_sets add constraint workout_sets_rir_check
  check (rir is null or (rir between 0 and 5 and rir * 2 = trunc(rir * 2)));

create view public.workout_set_metrics with (security_invoker = true) as
select ws.session_id, s.day, s.day_name, ws.exercise, ws.exercise_order, ws.set_no,
  ws.weight, ws.reps, ws.rir, ws.unilateral, ws.note,
  ws.weight * ws.reps::numeric * case when ws.unilateral then 2 else 1 end::numeric as tonnage,
  round(ws.weight * (1::numeric + (ws.reps + coalesce(ws.rir, 0))::numeric / 30.0), 1) as e1rm,
  ws.is_warmup, ws.rest_min
from public.workout_sets ws
join public.workout_sessions s on s.session_id = ws.session_id;

create view public.exercise_session_summary with (security_invoker = true) as
select session_id, day, day_name, exercise, min(exercise_order) as exercise_order, count(*) as sets,
  max(weight) as top_weight, max(e1rm) as best_e1rm, sum(tonnage) as tonnage,
  round(avg(rir), 1) as avg_rir, round(avg(rest_min), 1) as avg_rest
from public.workout_set_metrics
where not is_warmup
group by session_id, day, day_name, exercise;

revoke all on public.workout_set_metrics, public.exercise_session_summary from anon;
grant select on public.workout_set_metrics, public.exercise_session_summary to authenticated, service_role;

drop function public.workout_save_set(uuid, text, boolean, int, numeric, int, int, numeric, text);
create function public.workout_save_set(
  p_session uuid, p_exercise text, p_warmup boolean, p_set int,
  p_weight numeric, p_reps int, p_rir numeric default null, p_rest_min numeric default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.workout_sessions := public.workout_own_session(p_session);
  e jsonb := public.program_entry(s.program_version, s.day_name, p_exercise);
  w boolean := coalesce(p_warmup, false);
begin
  if e is null then raise exception '% is not on % in this session''s program', p_exercise, s.day_name; end if;
  if p_set is null or p_set < 1 or p_set > 20 then raise exception 'Set number must be 1-20'; end if;
  if w and p_set > 10 then raise exception 'At most 10 warmup sets'; end if;
  if p_weight is null or p_weight < 0 or p_weight > 2000 then raise exception 'Weight must be a number of lb'; end if;
  if p_reps is null or p_reps < 0 or p_reps > 100 then raise exception 'Reps must be a whole number 0-100'; end if;
  if not w and p_rir is null then raise exception 'RIR is required on working sets'; end if;
  if not w and p_rir is not null and (p_rir < 0 or p_rir > 5 or p_rir * 2 <> trunc(p_rir * 2)) then raise exception 'RIR must be 0-5 in steps of 0.5'; end if;
  if not w and p_rest_min is not null and (p_rest_min < 0 or p_rest_min > 30) then raise exception 'Rest must be 0-30 minutes'; end if;

  insert into public.workout_sets (session_id, exercise, exercise_order, set_no, weight, reps, rir, unit,
                                   unilateral, note, is_warmup, rest_min)
  values (p_session, p_exercise, coalesce((e->>'order')::int, 1), p_set, p_weight, p_reps,
          case when w then null else p_rir end, 'lb',
          coalesce((e->>'unilateral')::boolean, false),
          case when w then null else nullif(trim(p_note), '') end, w,
          case when w then null else p_rest_min end)
  on conflict (session_id, exercise, is_warmup, set_no) do update set
    weight = excluded.weight, reps = excluded.reps, rir = excluded.rir, note = excluded.note,
    rest_min = excluded.rest_min, unilateral = excluded.unilateral;
  perform public.workout_touch(p_session);
end;
$$;
revoke execute on function public.workout_save_set(uuid, text, boolean, int, numeric, int, numeric, numeric, text) from public, anon;
grant execute on function public.workout_save_set(uuid, text, boolean, int, numeric, int, numeric, numeric, text) to authenticated;
