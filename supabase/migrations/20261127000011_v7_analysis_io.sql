-- Training Philosophy v7: analysis input/output, and security for the v7 tables.

-- The app writes the doc text it ships with (src/lib/philosophy.ts) before serving analysis input.
create or replace function public.ensure_philosophy(p_version text, p_text text, p_source_url text)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_hash text := encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
  v_existing text;
begin
  select hash into v_existing from public.philosophy_versions where version = p_version;
  if v_existing is null then
    insert into public.philosophy_versions (version, text, hash, source_url) values (p_version, p_text, v_hash, p_source_url);
  elsif v_existing <> v_hash then
    raise exception 'philosophy % already stored with a different text (hash %). Bump the version.', p_version, v_existing;
  end if;
  return v_hash;
end;
$$;

-- Everything Part 8 defines, computed, for the analysis. The AI uses these and does not recount.
create or replace function public.v7_training_input(p_through date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'philosophy', (select jsonb_build_object('version', p.version, 'hash', p.hash, 'text', p.text)
                     from public.philosophy_versions p order by p.created_at desc limit 1),
    'as_of', p_through,
    'global', public.v7_global(p_through),
    'movements', (select jsonb_agg(to_jsonb(m) order by m.day_name, m.exercise)
                    from public.v7_movement_status(p_through) m
                   where m.in_program or m.last_day > p_through - 28),
    'muscles', (select jsonb_agg(to_jsonb(x)) from public.v7_muscles(p_through) x),
    'stall_cards', (select jsonb_agg(to_jsonb(c)) from public.v7_stall_cards(p_through) c),
    'coverage', (select jsonb_agg(to_jsonb(c)) from public.v7_coverage(p_through) c),
    'untracked_exercises', (select jsonb_agg(u.exercise) from public.v7_untracked_exercises() u),
    'program', (select jsonb_agg(to_jsonb(pa)) from public.v7_program_as_of(p_through) pa),
    'credits', (select jsonb_agg(jsonb_build_object('exercise', c.exercise, 'muscle', c.muscle, 'role', c.role,
                                                    'credit', c.credit, 'status', c.status, 'source', c.source, 'note', c.note)
                                 order by c.exercise, c.credit desc)
                  from public.exercise_muscle_credits c),
    'exercise_actions', (select jsonb_agg(jsonb_build_object('exercise', ea.exercise, 'action', ea.action, 'status', ea.status))
                           from public.exercise_actions ea),
    'open_questions', (select jsonb_agg(jsonb_build_object('exercise', q.exercise, 'muscle', q.muscle, 'question', q.question,
                                                           'asked_at', q.asked_at) order by q.asked_at)
                         from public.limiter_questions q where q.status = 'open'),
    'recent_answers', (select jsonb_agg(jsonb_build_object('exercise', q.exercise, 'muscle', q.muscle, 'question', q.question,
                                                           'answer', q.answer, 'answered_at', q.answered_at) order by q.answered_at)
                         from public.limiter_questions q where q.status = 'answered' and q.answered_at > now() - interval '30 days'),
    'movement_events', (select jsonb_agg(to_jsonb(e) - 'id' order by e.day)
                          from public.movement_events e where e.day > p_through - 90),
    'volume_changes', (select jsonb_agg(to_jsonb(v) - 'id' order by v.started_on)
                         from public.volume_changes v where v.status = 'active' or v.started_on > p_through - 90),
    'weight_trend', public.v7_weight_trend(p_through),
    'time_off_categories', (select jsonb_agg(t.category) from public.time_off_categories t));
$$;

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
              'exercise', es.exercise, 'working_sets', es.sets, 'top_weight', es.top_weight,
              'avg_rir', es.avg_rir)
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
    group by mc.metric, k.display_name, k.expected_unit)
  select jsonb_build_object(
    'generated_at', now(),
    'through_date', v_through,
    'timezone', (select value from public.app_config where key = 'timezone'),
    'rules', jsonb_build_object(
      'day_status', 'complete = food logged; incomplete = no food logged (nutrition excluded, everything else counts); no_data = no health file',
      'nutrition', 'nutrition values and baselines use complete days only',
      'training', 'training judgments follow training_v7.philosophy (the doc) and use its computed results; do not recompute them'),
    'counts', jsonb_build_object(
      'complete_days_7', (select count(*) from days where status = 'complete'),
      'incomplete_days_7', (select count(*) from days where status = 'incomplete'),
      'no_data_days_7', (select count(*) from days where status = 'no_data'),
      'complete_days_28', (select count(*) from public.day_status
                            where status = 'complete' and day > v_through - 28 and day <= v_through)),
    'days', (select jsonb_agg(to_jsonb(d) order by d.day) from days d),
    'baselines', (select jsonb_object_agg(metric, b) from baselines),
    'training_v7', public.v7_training_input(v_through),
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
        'through_date', a.through_date, 'philosophy_version', a.philosophy_version, 'summary', a.output->'summary',
        'insights', (select jsonb_agg(i->'title') from jsonb_array_elements(a.output->'insights') i))
        order by a.through_date desc)
        from (select * from public.analyses where status = 'complete'
               order by through_date desc, created_at desc limit 5) a)
  ) into v_result;

  return v_result;
end;
$$;


drop function public.submit_analysis(date, timestamptz, jsonb, text, jsonb);

create or replace function public.submit_analysis(
  p_through date, p_generated_at timestamptz, p_output jsonb, p_model text,
  p_philosophy_version text, p_proposals jsonb default null)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_ins jsonb;
  v_p jsonb;
  v_current text := (select version from public.philosophy_versions order by created_at desc limit 1);
begin
  if p_philosophy_version is distinct from v_current then
    raise exception 'philosophy_version must be % (got %)', v_current, p_philosophy_version;
  end if;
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

  insert into public.analyses (through_date, trigger, status, input_snapshot, output, model, philosophy_version)
  values (p_through, 'scheduled', 'complete', public.get_analysis_input(p_through), p_output, p_model, p_philosophy_version)
  returning id into v_id;

  -- Proposals are always provisional and never overwrite anything the lifter confirmed.
  for v_p in select * from jsonb_array_elements(coalesce(p_proposals->'credits', '[]'::jsonb)) loop
    if not exists (select 1 from public.muscles where muscle = v_p->>'muscle') then
      raise exception 'proposal: unknown muscle %', v_p->>'muscle';
    end if;
    insert into public.exercise_muscle_credits (exercise, muscle, role, credit, status, source, note)
    values (v_p->>'exercise', v_p->>'muscle', v_p->>'role', (v_p->>'credit')::numeric, 'provisional',
            'ai (' || p_philosophy_version || ')', nullif(v_p->>'reason', ''))
    on conflict (exercise, muscle) do update set
      role = excluded.role, credit = excluded.credit, source = excluded.source, note = excluded.note
      where public.exercise_muscle_credits.status = 'provisional'
        and public.exercise_muscle_credits.source not like 'lifter%';
  end loop;
  for v_p in select * from jsonb_array_elements(coalesce(p_proposals->'actions', '[]'::jsonb)) loop
    if not exists (select 1 from public.actions where action = v_p->>'action') then
      raise exception 'proposal: unknown action %', v_p->>'action';
    end if;
    insert into public.exercise_actions (exercise, action, status, source, note)
    values (v_p->>'exercise', v_p->>'action', 'provisional', 'ai (' || p_philosophy_version || ')', nullif(v_p->>'reason', ''))
    on conflict (exercise, action) do nothing;
  end loop;
  for v_p in select * from jsonb_array_elements(coalesce(p_proposals->'questions', '[]'::jsonb)) loop
    if coalesce(trim(v_p->>'question'), '') = '' or coalesce(trim(v_p->>'exercise'), '') = '' then
      raise exception 'proposal: a question needs exercise and question';
    end if;
    insert into public.limiter_questions (exercise, muscle, question, asked_by_analysis_id)
    select v_p->>'exercise', nullif(v_p->>'muscle', ''), v_p->>'question', v_id
     where not exists (select 1 from public.limiter_questions q
                        where q.status = 'open' and q.exercise = v_p->>'exercise'
                          and lower(q.question) = lower(v_p->>'question'));
  end loop;

  update public.journal_entries
     set read_by_analysis_id = v_id, read_at = now(), edited_after_read = false
   where updated_at <= p_generated_at
     and ((read_by_analysis_id is null and deleted_at is null) or edited_after_read);

  return v_id;
end;
$$;

-- ---------------------------------------------------------------- security
do $$
declare t text;
begin
  foreach t in array array['philosophy_versions', 'muscles', 'actions', 'exercise_actions', 'exercise_muscle_credits',
                           'limiter_questions', 'movement_events', 'volume_changes', 'time_off_categories']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
  -- what the lifter edits from the dashboard
  foreach t in array array['exercise_actions', 'exercise_muscle_credits', 'limiter_questions', 'movement_events', 'volume_changes']
  loop
    execute format('grant insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check ((select public.is_owner()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;

revoke all on public.program_exercises, public.current_program_exercises, public.v7_set_credits, public.v7_weekly_volume from anon;

revoke execute on function
  public.ensure_philosophy(text, text, text),
  public.get_analysis_input(date),
  public.submit_analysis(date, timestamptz, jsonb, text, text, jsonb),
  public.v7_training_input(date)
from public, anon, authenticated;

revoke execute on function
  public.v7_exposures(date), public.v7_movement_status(date), public.v7_global(date), public.v7_weight_trend(date),
  public.v7_muscles(date), public.v7_stall_cards(date), public.v7_coverage(date), public.v7_untracked_exercises(),
  public.v7_program_as_of(date), public.touch_updated_at()
from public, anon;
grant execute on function
  public.v7_exposures(date), public.v7_movement_status(date), public.v7_global(date), public.v7_weight_trend(date),
  public.v7_muscles(date), public.v7_stall_cards(date), public.v7_coverage(date), public.v7_untracked_exercises(),
  public.v7_program_as_of(date)
to authenticated;

-- Session summaries count working sets only (Part 8: warmups are left out of everything).
create or replace view public.workout_set_metrics with (security_invoker = true) as
select
  ws.session_id, s.day, s.day_name, ws.exercise, ws.exercise_order, ws.set_no,
  ws.weight, ws.reps, ws.rir, ws.unilateral, ws.note,
  ws.weight * ws.reps * (case when ws.unilateral then 2 else 1 end) as tonnage,
  round(ws.weight * (1 + (ws.reps + coalesce(ws.rir, 0)) / 30.0), 1) as e1rm,
  ws.is_warmup, ws.rest_min
from public.workout_sets ws
join public.workout_sessions s on s.session_id = ws.session_id;

create or replace view public.exercise_session_summary with (security_invoker = true) as
select
  session_id, day, day_name, exercise,
  min(exercise_order) as exercise_order,
  count(*) as sets,
  max(weight) as top_weight,
  max(e1rm) as best_e1rm,
  sum(tonnage) as tonnage,
  round(avg(rir), 1) as avg_rir
from public.workout_set_metrics
where not is_warmup
group by session_id, day, day_name, exercise;
