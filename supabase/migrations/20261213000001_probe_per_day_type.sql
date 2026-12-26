-- One volume probe per day type at once (ADR-091; a v7 Part 5 amendment the owner approved on 2026-12-13).
-- v7 said "one muscle at a time": with 15 of 17 muscles under 10 sets a week, one probe of 4 exposures at a
-- time takes most of a year to reach them all. A probe is scored on its own day type's sessions, so a probe on
-- Anterior and one on Posterior don't share a test. Still never two on one day type (the index), and a muscle is
-- not eligible while a running probe's movement is one of its own limiter movements (that set counts for it too).
-- Everything else in v7_muscles is unchanged (body copied from 20261211000003). The old index went first in no
-- order that matters: both indexes refuse a second probe on one day type, and the running code reads neither.
create unique index if not exists volume_changes_one_active_probe_per_day on public.volume_changes (day_name)
  where kind = 'probe' and status = 'active';
drop index if exists public.volume_changes_one_active_probe;

create or replace function public.v7_muscles(p_as_of date default null::date)
 returns table(muscle text, display_name text, week_volume numeric, week_provisional boolean, last_week_volume numeric, last_week_provisional boolean, limiter_coverage_this_week text, limiter_coverage_last_week text, movements jsonb, muscle_stalled boolean, probe text)
 language plpgsql
 stable
 set search_path to ''
as $function$
#variable_conflict use_column
declare
  v_as_of date := coalesce(p_as_of, public.local_today());
  v_week date := date_trunc('week', v_as_of)::date;
  v_probes jsonb; own record; v_overlap text; v_taken text; v_free boolean;
  m record; mv jsonb; cut record; n int;
  all_ok boolean; any_stalled boolean; grooved_n int; stalled_n int;
  -- Read once, not once per muscle (18 muscles × these reads took ~2 s as the owner).
  v_status jsonb; v_vol jsonb; k_this text; k_last text; w jsonb;
begin
  -- The running probes: at most one per day type (ADR-091).
  select coalesce(jsonb_agg(jsonb_build_object('muscle', vc.muscle, 'day_name', vc.day_name, 'exercise', vc.exercise)), '[]'::jsonb)
    into v_probes from public.volume_changes vc where vc.kind = 'probe' and vc.status = 'active';

  select coalesce(jsonb_agg(jsonb_build_object('day_name', s.day_name, 'exercise', s.exercise, 'status', s.status, 'grooved', s.grooved)), '[]'::jsonb)
    into v_status from public.v7_movement_status(v_as_of) s where s.in_program;
  select coalesce(jsonb_object_agg(v.muscle || '|' || v.week::text, jsonb_build_object('volume', v.volume, 'provisional', v.provisional,
           'limiter_sets', v.limiter_sets, 'limiter_confirmed', v.limiter_confirmed)), '{}'::jsonb)
    into v_vol from public.v7_weekly_volume v where v.week in (v_week, v_week - 7);

  for m in select * from public.muscles order by sort loop
    muscle := m.muscle; display_name := m.display_name;
    k_this := m.muscle || '|' || v_week::text; k_last := m.muscle || '|' || (v_week - 7)::text;

    w := v_vol -> k_this;
    week_volume := (w ->> 'volume')::numeric; week_provisional := (w ->> 'provisional')::boolean;
    limiter_coverage_this_week := case when w is null then 'not trained'
      when (w ->> 'volume') is null then 'not trained'
      when (w ->> 'limiter_sets')::bigint = 0 then 'missing'
      when (w ->> 'limiter_confirmed')::boolean then 'covered' else 'covered (provisional)' end;

    w := v_vol -> k_last;
    last_week_volume := (w ->> 'volume')::numeric; last_week_provisional := (w ->> 'provisional')::boolean;
    limiter_coverage_last_week := case when w is null then 'not trained'
      when (w ->> 'limiter_sets')::bigint = 0 then 'missing'
      when (w ->> 'limiter_confirmed')::boolean then 'covered' else 'covered (provisional)' end;

    select jsonb_agg(jsonb_build_object('day_name', s.day_name, 'exercise', s.exercise, 'status', s.status,
                                        'grooved', s.grooved, 'role', c.role, 'limiter_status', c.status)),
           coalesce(bool_and(s.status in ('progressing', 'add_weight')) filter (where s.grooved), false)
             and count(*) filter (where not s.grooved) = 0 and count(*) > 0,
           coalesce(bool_or(s.status = 'stalled'), false),
           count(*) filter (where s.grooved), count(*) filter (where s.grooved and s.status = 'stalled')
      into mv, all_ok, any_stalled, grooved_n, stalled_n
      from jsonb_to_recordset(v_status) as s(day_name text, exercise text, status text, grooved boolean)
      join public.exercise_muscle_credits c on c.exercise = s.exercise and c.muscle = m.muscle
                                           and c.role in ('limiter', 'co_limiter');
    movements := coalesce(mv, '[]'::jsonb);
    muscle_stalled := grooved_n > 0 and stalled_n = grooved_n;

    select * into own from public.volume_changes vc where vc.kind = 'probe' and vc.status = 'active' and vc.muscle = m.muscle limit 1;
    if own.id is not null then
      select count(*) into n from public.workout_sessions ws
       where ws.day_name = own.day_name and ws.day >= own.started_on and ws.day <= v_as_of
         and exists (select 1 from public.workout_sets x where x.session_id = ws.session_id
                       and x.exercise = own.exercise and not x.is_warmup);
      probe := case when n >= 4 then 'probe held 4 exposures: decide keep or remove'
                    else format('probe active: %s of 4 exposures on %s', n, own.exercise) end;
    else
      -- Another probe blocks this muscle when its set lands on one of this muscle's limiter movements, or when
      -- every day type this muscle is the limiter on already has a probe (ADR-091).
      select string_agg(distinct p ->> 'muscle', ', ') into v_overlap from jsonb_array_elements(v_probes) p
       where exists (select 1 from jsonb_array_elements(movements) x where x ->> 'exercise' = p ->> 'exercise');
      select string_agg(distinct p ->> 'muscle', ', ') into v_taken from jsonb_array_elements(v_probes) p
       where exists (select 1 from jsonb_array_elements(movements) x where x ->> 'day_name' = p ->> 'day_name');
      select exists (select 1 from jsonb_array_elements(movements) x
                      where not exists (select 1 from jsonb_array_elements(v_probes) p where p ->> 'day_name' = x ->> 'day_name'))
        into v_free;
      select * into cut from public.volume_changes vc
       where vc.kind = 'mrv_cut' and vc.muscle = m.muscle order by vc.started_on desc limit 1;
      if cut.id is not null then
        select count(distinct ws.session_id) into n
          from public.workout_sessions ws
          join public.workout_sets x on x.session_id = ws.session_id and not x.is_warmup
          join public.exercise_muscle_credits c on c.exercise = x.exercise and c.muscle = m.muscle
                                               and c.role in ('limiter', 'co_limiter')
         where ws.day > cut.started_on and ws.day <= v_as_of;
      end if;
      probe := case
        when cut.id is not null and n < 6 then format('waiting after MRV cut: %s of 6 exposures', n)
        when movements = '[]'::jsonb then 'no movement where it is the limiter'
        when v_overlap is not null then format('another probe is running (%s)', v_overlap)
        when not v_free then format('another probe is running (%s)', v_taken)
        when any_stalled then 'not eligible: a movement is stalled'
        when not all_ok then 'not eligible: every movement must be grooved and progressing'
        else 'eligible for a probe' end;
    end if;
    return next;
  end loop;
end;
$function$;
