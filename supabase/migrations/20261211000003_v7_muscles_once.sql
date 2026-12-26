-- v7_muscles read v7_movement_status and v7_weekly_volume once per muscle (18 muscles): about 2 s as the
-- owner on 2026-12-11, the slowest read in every cold dashboard load. Same function, same output: the two
-- reads happen once, before the loop. Checked live inside begin/rollback: identical rows today and for
-- 2026-12-02, 1938 ms -> 178 ms as the owner. Tested by scripts/db/v7-muscles-once.test.sql against
-- the previous body.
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
  v_active_probe record;
  m record; mv jsonb; cut record; n int;
  all_ok boolean; any_stalled boolean; grooved_n int; stalled_n int;
  -- Read once, not once per muscle (18 muscles × these reads took ~2 s as the owner).
  v_status jsonb; v_vol jsonb; k_this text; k_last text; w jsonb;
begin
  select * into v_active_probe from public.volume_changes where kind = 'probe' and status = 'active' limit 1;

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

    if v_active_probe.id is not null and v_active_probe.muscle = m.muscle then
      select count(*) into n from public.workout_sessions ws
       where ws.day_name = v_active_probe.day_name and ws.day >= v_active_probe.started_on and ws.day <= v_as_of
         and exists (select 1 from public.workout_sets x where x.session_id = ws.session_id
                       and x.exercise = v_active_probe.exercise and not x.is_warmup);
      probe := case when n >= 4 then 'probe held 4 exposures: decide keep or remove'
                    else format('probe active: %s of 4 exposures on %s', n, v_active_probe.exercise) end;
    else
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
        when v_active_probe.id is not null then format('another probe is running (%s)', v_active_probe.muscle)
        when any_stalled then 'not eligible: a movement is stalled'
        when not all_ok then 'not eligible: every movement must be grooved and progressing'
        else 'eligible for a probe' end;
    end if;
    return next;
  end loop;
end;
$function$;
