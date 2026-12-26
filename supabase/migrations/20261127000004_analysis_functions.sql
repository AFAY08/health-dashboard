-- Analysis interface used by the Claude Code scheduled task.
-- The task may only call get_analysis_input() and submit_analysis().

create or replace function public.get_analysis_input(p_through date default null)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_through date := coalesce(p_through, public.local_today() - 1);
  v_from date := v_through - 6;
  v_result jsonb;
begin
  if v_through >= public.local_today() then
    raise exception 'through date % is not a finished day', v_through;
  end if;

  with
  win as (select generate_series(v_from, v_through, interval '1 day')::date as day),
  sick_days as (
    select distinct day from public.journal_entries
     where deleted_at is null and category in ('Sick', 'Injury/Pain')),
  days as (
    select w.day,
      coalesce(s.status, 'no_data') as status,
      coalesce(s.overridden, false) as overridden,
      (select jsonb_object_agg(mc.metric, round(mc.value, 2))
         from public.metrics_counted mc
         join public.metric_catalog k on k.metric = mc.metric and k.key_metric
        where mc.day = w.day) as metrics,
      (select to_jsonb(ss) - 'raw_file_id' from public.sleep_sessions ss where ss.day = w.day) as sleep,
      (select jsonb_agg(jsonb_build_object(
          'day_name', ws.day_name, 'session_note', ws.session_note,
          'exercises', (select jsonb_agg(jsonb_build_object(
              'exercise', es.exercise, 'sets', es.sets, 'top_weight', es.top_weight,
              'best_e1rm', es.best_e1rm, 'tonnage', es.tonnage, 'avg_rir', es.avg_rir)
              order by es.exercise_order)
            from public.exercise_session_summary es where es.session_id = ws.session_id)))
         from public.workout_sessions ws where ws.day = w.day) as workouts,
      (select jsonb_agg(jsonb_build_object('category', j.category, 'text', j.text,
          'minutes', j.minutes, 'distance_mi', j.distance_mi))
         from public.journal_entries j where j.day = w.day and j.deleted_at is null) as notes
    from win w
    left join public.day_status s on s.day = w.day),
  baselines as (
    select mc.metric,
      jsonb_build_object(
        'display_name', k.display_name, 'unit', k.expected_unit,
        'avg_28', round(avg(mc.value) filter (where mc.day > v_through - 28), 2),
        'sd_28', round(stddev_samp(mc.value) filter (where mc.day > v_through - 28), 2),
        'n_28', count(*) filter (where mc.day > v_through - 28),
        'avg_90', round(avg(mc.value), 2),
        'sd_90', round(stddev_samp(mc.value), 2),
        'n_90', count(*)) as b
    from public.metrics_counted mc
    join public.metric_catalog k on k.metric = mc.metric and k.key_metric
    where mc.day > v_through - 90 and mc.day <= v_through
    group by mc.metric, k.display_name, k.expected_unit),
  ex_sessions as (
    select es.*,
      row_number() over (partition by es.exercise order by es.day desc) as rn
    from public.exercise_session_summary es
    where es.day <= v_through and es.day > v_through - 90
      and es.day not in (select day from sick_days)),
  training as (
    select e.exercise,
      jsonb_build_object(
        'unilateral', coalesce(c.unilateral, false),
        'limiter', c.limiter,
        'recent_sessions', jsonb_agg(jsonb_build_object(
            'day', e.day, 'day_name', e.day_name, 'sets', e.sets, 'top_weight', e.top_weight,
            'best_e1rm', e.best_e1rm, 'tonnage', e.tonnage, 'avg_rir', e.avg_rir)
          order by e.day desc) filter (where e.rn <= 8),
        'stalled',
          count(*) filter (where e.rn <= 3) = 3
          and max(e.best_e1rm) filter (where e.rn > 3) is not null
          and max(e.best_e1rm) filter (where e.rn <= 3) <= max(e.best_e1rm) filter (where e.rn > 3)
      ) as t
    from ex_sessions e
    left join public.exercise_catalog c on c.name = e.exercise
    group by e.exercise, c.unilateral, c.limiter)
  select jsonb_build_object(
    'generated_at', now(),
    'through_date', v_through,
    'timezone', (select value from public.app_config where key = 'timezone'),
    'rules', jsonb_build_object(
      'day_status', 'complete = food logged; incomplete = no food logged (nutrition excluded, everything else counts); no_data = no health file',
      'nutrition', 'nutrition values and baselines use complete days only',
      'stalled', 'no best e1RM gain in the last 3 sessions vs earlier best; sessions on Sick or Injury/Pain days excluded',
      'e1rm', 'weight * (1 + (reps + RIR) / 30); tonnage doubles for unilateral lifts'),
    'counts', jsonb_build_object(
      'complete_days_7', (select count(*) from days where status = 'complete'),
      'incomplete_days_7', (select count(*) from days where status = 'incomplete'),
      'no_data_days_7', (select count(*) from days where status = 'no_data'),
      'complete_days_28', (select count(*) from public.day_status
                            where status = 'complete' and day > v_through - 28 and day <= v_through)),
    'days', (select jsonb_agg(to_jsonb(d) order by d.day) from days d),
    'baselines', (select jsonb_object_agg(metric, b) from baselines),
    'training', (select jsonb_object_agg(exercise, t) from training),
    'program', jsonb_build_object(
      'current', (select payload from public.program_versions order by applied_at desc limit 1),
      'changes_last_28_days', (select jsonb_agg(jsonb_build_object('version', version, 'applied_at', applied_at)
                                 order by applied_at)
                                 from public.program_versions where applied_at > now() - interval '28 days')),
    'notes_pending', (select jsonb_agg(jsonb_build_object(
        'id', j.id, 'day', j.day, 'category', j.category, 'text', j.text,
        'minutes', j.minutes, 'distance_mi', j.distance_mi,
        'deleted', j.deleted_at is not null, 'edited_after_read', j.edited_after_read)
        order by j.day)
        from public.journal_entries j
       where (j.read_by_analysis_id is null and j.deleted_at is null) or j.edited_after_read),
    'previous_analyses', (select jsonb_agg(jsonb_build_object(
        'through_date', a.through_date, 'summary', a.output->'summary',
        'insights', (select jsonb_agg(i->'title') from jsonb_array_elements(a.output->'insights') i))
        order by a.through_date desc)
        from (select * from public.analyses where status = 'complete'
               order by through_date desc, created_at desc limit 5) a)
  ) into v_result;

  return v_result;
end;
$$;

create or replace function public.submit_analysis(
  p_through date, p_generated_at timestamptz, p_output jsonb, p_model text,
  p_input jsonb default null)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_ins jsonb;
begin
  if p_output is null or jsonb_typeof(p_output) <> 'object' then
    raise exception 'output must be a JSON object';
  end if;
  if coalesce(trim(p_output->>'summary'), '') = '' then
    raise exception 'output.summary is required';
  end if;
  if jsonb_typeof(p_output->'insights') <> 'array' then
    raise exception 'output.insights must be an array';
  end if;
  for v_ins in select * from jsonb_array_elements(p_output->'insights') loop
    if coalesce(v_ins->>'category', '') not in
         ('sleep', 'nutrition', 'training', 'activity', 'vitals', 'body', 'recovery', 'general') then
      raise exception 'insight category invalid: %', v_ins->>'category';
    end if;
    if coalesce(trim(v_ins->>'title'), '') = '' or coalesce(trim(v_ins->>'body'), '') = '' then
      raise exception 'insight needs title and body';
    end if;
    if coalesce(v_ins->>'confidence', '') not in ('low', 'medium', 'high') then
      raise exception 'insight confidence must be low, medium or high';
    end if;
    if jsonb_typeof(v_ins->'evidence') <> 'array' or jsonb_array_length(v_ins->'evidence') = 0 then
      raise exception 'insight "%" needs at least one evidence item', v_ins->>'title';
    end if;
  end loop;

  insert into public.analyses (through_date, trigger, status, input_snapshot, output, model)
  values (p_through, 'scheduled', 'complete', p_input, p_output, p_model)
  returning id into v_id;

  update public.journal_entries
     set read_by_analysis_id = v_id, read_at = now(), edited_after_read = false
   where updated_at <= p_generated_at
     and ((read_by_analysis_id is null and deleted_at is null) or edited_after_read);

  return v_id;
end;
$$;
