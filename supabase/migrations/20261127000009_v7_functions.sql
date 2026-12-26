-- Training Philosophy v7: Part 8 computed in SQL. The analysis gets these results, not raw sets.
-- A movement is (day type, exercise): exposures are compared within one day type (Part 8 DAY TYPE).

-- ---------------------------------------------------------------- ingest: warmups and rest
create or replace function public.apply_workout_session(
  p_raw_file_id uuid, p_source_modified timestamptz, p_session jsonb,
  p_warnings jsonb default '[]'::jsonb)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid := (p_session->>'session_id')::uuid;
  v_day date := (p_session->>'date')::date;
  v_existing timestamptz;
begin
  select source_modified_time into v_existing from public.workout_sessions
   where session_id = v_id for update;
  if v_existing is not null and v_existing > p_source_modified then
    update public.raw_files set status = 'superseded', processed_at = now(), warnings = p_warnings
     where id = p_raw_file_id;
    return 'superseded';
  end if;

  insert into public.workout_sessions (session_id, day, day_name, program_version, session_note,
                                       sent_at, raw_file_id, source_modified_time)
  values (v_id, v_day, p_session->>'day', p_session->>'program_version',
          nullif(p_session->>'session_note', ''), (p_session->>'sent_at')::timestamptz,
          p_raw_file_id, p_source_modified)
  on conflict (session_id) do update set
    day = excluded.day, day_name = excluded.day_name, program_version = excluded.program_version,
    session_note = excluded.session_note, sent_at = excluded.sent_at,
    raw_file_id = excluded.raw_file_id, source_modified_time = excluded.source_modified_time;

  delete from public.workout_sets where session_id = v_id;
  insert into public.workout_sets (session_id, exercise, exercise_order, set_no, weight, reps, rir,
                                   unit, unilateral, note, is_warmup, rest_min)
  select v_id, e->>'name', (e->>'order')::int, (s->>'set')::int, (s->>'weight')::numeric,
         (s->>'reps')::int, (s->>'rir')::int, coalesce(s->>'unit', 'lb'),
         coalesce((e->>'unilateral')::boolean, false), nullif(s->>'note', ''),
         coalesce((s->>'warmup')::boolean, false), (s->>'rest_min')::numeric
    from jsonb_array_elements(p_session->'exercises') e,
         jsonb_array_elements(e->'sets') s;

  insert into public.exercise_catalog (name, unilateral, limiter, first_seen, last_seen)
  select e->>'name', coalesce((e->>'unilateral')::boolean, false), nullif(e->>'limiter', ''), v_day, v_day
    from jsonb_array_elements(p_session->'exercises') e
  on conflict (name) do update set
    unilateral = excluded.unilateral,
    limiter = coalesce(excluded.limiter, public.exercise_catalog.limiter),
    first_seen = least(public.exercise_catalog.first_seen, excluded.first_seen),
    last_seen = greatest(public.exercise_catalog.last_seen, excluded.last_seen);

  update public.raw_files set status = 'ingested', processed_at = now(), error = null,
         warnings = p_warnings
   where id = p_raw_file_id;
  return 'ingested';
end;
$$;

-- ---------------------------------------------------------------- program rep ranges
create view public.program_exercises with (security_invoker = true) as
select p.version, p.applied_at, d->>'day' as day_name, e->>'name' as exercise,
       (e->>'order')::int as ex_order, (e->>'sets')::int as sets,
       (e->>'rep_min')::int as rep_min, (e->>'rep_max')::int as rep_max
  from public.program_versions p,
       jsonb_array_elements(p.payload->'days') d,
       jsonb_array_elements(d->'exercises') e;

create view public.current_program_exercises with (security_invoker = true) as
select pe.* from public.program_exercises pe
 where pe.version = (select version from public.program_versions order by applied_at desc limit 1);

-- ---------------------------------------------------------------- exposures (Part 8)
create or replace function public.v7_exposures(p_as_of date default null)
returns table (
  day_name text, exercise text, session_id uuid, day date,
  k_groove int, k_baseline int, ex_order int, n_sets int,
  top_weight numeric, reps_at_top int, rep_min int, rep_max int,
  all_ge_min boolean, top_of_range boolean,
  rest_med numeric, rest_usual numeric, rest_checked boolean, comparable boolean,
  time_off boolean, in_recovery boolean,
  beats_best boolean, best_top numeric, best_reps int,
  learning boolean, stall_streak int, raw_streak int)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_as_of date := coalesce(p_as_of, public.local_today());
  r record;
  cur text := null;
  prev_day date; prev_order int;
  b_top numeric; b_reps int;
  rests numeric[];
  rec_left int; pre_top numeric; pre_reps int;
  ev_groove boolean; ev_any boolean; journal_off boolean; matches boolean; rest_ok boolean;
begin
  for r in
    with w as (
      select ws.*, s.day, s.day_name, s.sent_at, s.program_version
        from public.workout_sets ws
        join public.workout_sessions s on s.session_id = ws.session_id
       where not ws.is_warmup and s.day <= v_as_of),
    agg as (
      select w.session_id, w.day, w.day_name, w.sent_at, w.program_version, w.exercise,
             min(w.exercise_order) as ex_order, count(*)::int as n_sets, max(w.weight) as top_weight,
             (percentile_cont(0.5) within group (order by w.rest_min)
                filter (where w.rest_min is not null))::numeric as rest_med,
             min(w.reps) as min_reps, max(w.reps) as max_reps
        from w group by 1, 2, 3, 4, 5, 6),
    sess as (
      select s.session_id, s.day, s.day_name,
             s.day - lag(s.day) over (partition by s.day_name order by s.day, s.sent_at) as gap
        from public.workout_sessions s where s.day <= v_as_of),
    sess_off as (
      select x.session_id,
             x.gap is not null and x.gap > coalesce((
               select percentile_cont(0.5) within group (order by g.gap)
                 from (select y.gap from sess y
                        where y.day_name = x.day_name and y.day < x.day and y.gap is not null
                        order by y.day desc limit 8) g), 1e9) + 3 as gap_off
        from sess x)
    select a.*,
           (select sum(w2.reps) from w w2
             where w2.session_id = a.session_id and w2.exercise = a.exercise and w2.weight = a.top_weight)::int as reps_at_top,
           rng.rep_min, rng.rep_max, so.gap_off
      from agg a
      join sess_off so on so.session_id = a.session_id
      left join lateral (
        select pe.rep_min, pe.rep_max from public.program_exercises pe
         where pe.day_name = a.day_name and pe.exercise = a.exercise
           and (pe.version = a.program_version or pe.applied_at <= a.sent_at)
         order by (pe.version = a.program_version) desc, pe.applied_at desc
         limit 1) rng on true
     order by a.day_name, a.exercise, a.day, a.sent_at
  loop
    if cur is distinct from r.day_name || '|' || r.exercise then
      cur := r.day_name || '|' || r.exercise;
      k_groove := 0; k_baseline := 0; prev_day := null; prev_order := null;
      b_top := null; b_reps := null; rests := '{}'; stall_streak := 0; raw_streak := 0; rec_left := 0;
    end if;

    -- Movement events since the previous exposure (Part 6 FORM RESET, Part 5 step 2).
    select coalesce(bool_or(e.kind in ('form_reset', 'setup_change', 'range_change')), false),
           coalesce(bool_or(true), false)
      into ev_groove, ev_any
      from public.movement_events e
     where e.exercise = r.exercise and (e.day_name is null or e.day_name = r.day_name)
       and e.day <= r.day and (prev_day is null or e.day > prev_day);
    -- A change in exercise order breaks comparability: new baseline (Part 6, Part 8 COMPARABLE).
    if prev_order is not null and r.ex_order is distinct from prev_order then ev_any := true; end if;

    if ev_groove then k_groove := 0; end if;
    if ev_any then
      k_baseline := 0; b_top := null; b_reps := null; rests := '{}';
      stall_streak := 0; raw_streak := 0; rec_left := 0;
    end if;
    k_groove := k_groove + 1;
    k_baseline := k_baseline + 1;

    -- TIME OFF: logged illness/injury/travel since the previous exposure, or a long day-type gap.
    select exists (
      select 1 from public.journal_entries j
        join public.time_off_categories c on c.category = j.category
       where j.deleted_at is null and prev_day is not null and j.day > prev_day and j.day <= r.day)
      into journal_off;
    time_off := prev_day is not null and (journal_off or coalesce(r.gap_off, false));

    -- RECOVERY WINDOW: until it matches the pre-break best, or 3 exposures pass.
    if time_off and b_top is not null then
      pre_top := b_top; pre_reps := b_reps; rec_left := 3;
    end if;
    if rec_left > 0 then
      matches := r.top_weight > pre_top or (r.top_weight = pre_top and r.reps_at_top >= pre_reps);
      if matches then rec_left := 0; in_recovery := false;
      else in_recovery := true; rec_left := rec_left - 1; end if;
    else
      in_recovery := false;
    end if;

    -- COMPARABLE: rest within a minute of its usual. Unlogged rest = unchecked, not assumed fine.
    select percentile_cont(0.5) within group (order by x) into rest_usual from unnest(rests) x;
    rest_checked := r.rest_med is not null and rest_usual is not null;
    rest_ok := not rest_checked or abs(r.rest_med - rest_usual) <= 1;
    comparable := rest_ok;
    if r.rest_med is not null then rests := rests || r.rest_med; end if;

    -- BEATS / PREVIOUS BEST.
    all_ge_min := case when r.rep_min is null then null else r.min_reps >= r.rep_min end;
    top_of_range := case when r.rep_max is null then null
                         else r.min_reps >= r.rep_max - 1 and r.max_reps >= r.rep_max end;
    if b_top is null then
      beats_best := null;
      b_top := r.top_weight; b_reps := r.reps_at_top;
    else
      beats_best := (r.top_weight > b_top and coalesce(all_ge_min, true))
                 or (r.top_weight = b_top and r.reps_at_top > b_reps);
      if beats_best then b_top := r.top_weight; b_reps := r.reps_at_top; end if;
    end if;

    -- GROOVED: 6 exposures since first done or last form reset. Before that it's learning.
    learning := k_groove <= 6;

    -- STALL: consecutive comparable, grooved, non-recovery exposures that don't beat the best.
    if learning or beats_best is null or beats_best then raw_streak := 0; else raw_streak := raw_streak + 1; end if;
    if learning or beats_best is null or beats_best or in_recovery or not comparable then stall_streak := 0;
    else stall_streak := stall_streak + 1; end if;

    day_name := r.day_name; exercise := r.exercise; session_id := r.session_id; day := r.day;
    ex_order := r.ex_order; n_sets := r.n_sets; top_weight := r.top_weight; reps_at_top := r.reps_at_top;
    rep_min := r.rep_min; rep_max := r.rep_max; rest_med := r.rest_med;
    best_top := b_top; best_reps := b_reps;
    return next;

    prev_day := r.day; prev_order := r.ex_order;
  end loop;
end;
$$;

-- ---------------------------------------------------------------- movement board
create or replace function public.v7_movement_status(p_as_of date default null)
returns table (
  day_name text, exercise text, status text, grooved boolean, exposures_since_reset int,
  last_day date, last_top_weight numeric, last_reps_at_top int, best_top numeric, best_reps int,
  rep_min int, rep_max int, top_of_range boolean, progressing boolean,
  stall_streak int, raw_streak int, in_recovery boolean, rest_logged boolean,
  limiters jsonb, limiter_confirmed boolean, in_program boolean)
language sql
stable
set search_path = ''
as $$
  with e as (
    select x.*, row_number() over (partition by x.day_name, x.exercise order by x.day desc) as rn
      from public.v7_exposures(p_as_of) x),
  last as (select * from e where rn = 1),
  recent as (
    select day_name, exercise, coalesce(bool_or(beats_best), false) as progressing,
           bool_or(rest_med is not null) as rest_logged
      from e where rn <= 3 group by 1, 2)
  select l.day_name, l.exercise,
         case when l.k_groove < 6 then 'learning'
              when l.in_recovery then 'recovery'
              when l.top_of_range then 'add_weight'
              when l.stall_streak >= 3 then 'stalled'
              when r.progressing then 'progressing'
              else 'holding' end,
         l.k_groove >= 6, l.k_groove, l.day, l.top_weight, l.reps_at_top, l.best_top, l.best_reps,
         l.rep_min, l.rep_max, l.top_of_range, r.progressing, l.stall_streak, l.raw_streak,
         l.in_recovery, r.rest_logged,
         (select jsonb_agg(jsonb_build_object('muscle', c.muscle, 'role', c.role, 'status', c.status))
            from public.exercise_muscle_credits c
           where c.exercise = l.exercise and c.role in ('limiter', 'co_limiter')),
         coalesce((select bool_and(c.status = 'confirmed') from public.exercise_muscle_credits c
                    where c.exercise = l.exercise and c.role in ('limiter', 'co_limiter')), false),
         exists (select 1 from public.current_program_exercises cp
                  where cp.day_name = l.day_name and cp.exercise = l.exercise)
    from last l join recent r using (day_name, exercise);
$$;

-- ---------------------------------------------------------------- weekly volume (Part 4)
create view public.v7_set_credits with (security_invoker = true) as
select ws.session_id, s.day, date_trunc('week', s.day)::date as week, s.day_name,
       ws.exercise, ws.set_no, c.muscle, c.role, c.credit, c.status
  from public.workout_sets ws
  join public.workout_sessions s on s.session_id = ws.session_id
  join public.exercise_muscle_credits c on c.exercise = ws.exercise
 where not ws.is_warmup and c.credit > 0;

create view public.v7_weekly_volume with (security_invoker = true) as
select muscle, week,
       sum(credit) as volume,
       bool_or(status = 'provisional') as provisional,
       count(*) filter (where role in ('limiter', 'co_limiter')) as limiter_sets,
       bool_or(role in ('limiter', 'co_limiter') and status = 'confirmed') as limiter_confirmed
  from public.v7_set_credits
 group by muscle, week;

-- ---------------------------------------------------------------- global stall (Part 5 step 3)
create or replace function public.v7_global(p_as_of date default null)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_as_of date := coalesce(p_as_of, public.local_today());
  v_grooved int; v_stalled int; v_prog int;
  v_weeks jsonb := '[]'::jsonb;
  v_counts int[] := '{}';
  d date;
  i int;
begin
  select count(*) filter (where grooved), count(*) filter (where grooved and status = 'stalled'),
         count(*) filter (where grooved and progressing)
    into v_grooved, v_stalled, v_prog
    from public.v7_movement_status(v_as_of) where in_program;

  -- grooved movements progressing at the end of each of the last 4 weeks (Sundays)
  for i in reverse 3..0 loop
    d := (date_trunc('week', v_as_of)::date - 1) - 7 * i;
    v_counts := v_counts || (select count(*)::int from public.v7_movement_status(d) m where m.grooved and m.progressing);
    v_weeks := v_weeks || jsonb_build_object('week_ending', d, 'grooved_progressing', v_counts[array_length(v_counts, 1)]);
  end loop;

  return jsonb_build_object(
    'grooved_movements', v_grooved,
    'grooved_stalled', v_stalled,
    'grooved_progressing', v_prog,
    'half_or_more_stalled', v_grooved > 0 and v_stalled * 2 >= v_grooved,
    'progressing_by_week', v_weeks,
    'progressing_fell_3_weeks', v_counts[1] > v_counts[2] and v_counts[2] > v_counts[3] and v_counts[3] > v_counts[4],
    'global_stall', (v_grooved > 0 and v_stalled * 2 >= v_grooved)
                    or (v_counts[1] > v_counts[2] and v_counts[2] > v_counts[3] and v_counts[3] > v_counts[4]));
end;
$$;

-- ---------------------------------------------------------------- weight trend (Part 5 step 6)
create or replace function public.v7_weight_trend(p_as_of date default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with d as (select coalesce(p_as_of, public.local_today()) as as_of),
  w as (
    select m.day, m.value from public.daily_metrics m, d
     where m.metric = 'weight_body_mass' and not m.is_outlier
       and m.day > d.as_of - 14 and m.day <= d.as_of)
  select jsonb_build_object(
    'last_7_avg_lb', round((select avg(value) from w, d where w.day > d.as_of - 7), 1),
    'prior_7_avg_lb', round((select avg(value) from w, d where w.day <= d.as_of - 7), 1),
    'weigh_ins', (select count(*) from w),
    'change_lb', round((select avg(value) from w, d where w.day > d.as_of - 7)
                     - (select avg(value) from w, d where w.day <= d.as_of - 7), 1),
    'flag', case
      when (select count(*) from w, d where w.day > d.as_of - 7) = 0
        or (select count(*) from w, d where w.day <= d.as_of - 7) = 0 then 'not enough weigh-ins to check'
      when (select avg(value) from w, d where w.day > d.as_of - 7)
         - (select avg(value) from w, d where w.day <= d.as_of - 7) <= 0
        then 'weight flat or down: check intake before calling MRV'
      else null end);
$$;

-- ---------------------------------------------------------------- muscle table
create or replace function public.v7_muscles(p_as_of date default null)
returns table (
  muscle text, display_name text,
  week_volume numeric, week_provisional boolean, last_week_volume numeric, last_week_provisional boolean,
  limiter_coverage_this_week text, limiter_coverage_last_week text,
  movements jsonb, muscle_stalled boolean, probe text)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_as_of date := coalesce(p_as_of, public.local_today());
  v_week date := date_trunc('week', v_as_of)::date;
  v_active_probe record;
  m record; mv jsonb; cut record; n int;
  all_ok boolean; any_stalled boolean; grooved_n int; stalled_n int;
begin
  select * into v_active_probe from public.volume_changes where kind = 'probe' and status = 'active' limit 1;

  for m in select * from public.muscles order by sort loop
    muscle := m.muscle; display_name := m.display_name;
    select v.volume, v.provisional into week_volume, week_provisional
      from public.v7_weekly_volume v where v.muscle = m.muscle and v.week = v_week;
    select v.volume, v.provisional into last_week_volume, last_week_provisional
      from public.v7_weekly_volume v where v.muscle = m.muscle and v.week = v_week - 7;
    limiter_coverage_this_week := (
      select case when v.volume is null then 'not trained'
                  when v.limiter_sets = 0 then 'missing'
                  when v.limiter_confirmed then 'covered' else 'covered (provisional)' end
        from public.v7_weekly_volume v where v.muscle = m.muscle and v.week = v_week);
    limiter_coverage_this_week := coalesce(limiter_coverage_this_week, 'not trained');
    limiter_coverage_last_week := coalesce((
      select case when v.limiter_sets = 0 then 'missing'
                  when v.limiter_confirmed then 'covered' else 'covered (provisional)' end
        from public.v7_weekly_volume v where v.muscle = m.muscle and v.week = v_week - 7), 'not trained');

    select jsonb_agg(jsonb_build_object('day_name', s.day_name, 'exercise', s.exercise, 'status', s.status,
                                        'grooved', s.grooved, 'role', c.role, 'limiter_status', c.status)),
           coalesce(bool_and(s.status in ('progressing', 'add_weight')) filter (where s.grooved), false)
             and count(*) filter (where not s.grooved) = 0 and count(*) > 0,
           coalesce(bool_or(s.status = 'stalled'), false),
           count(*) filter (where s.grooved), count(*) filter (where s.grooved and s.status = 'stalled')
      into mv, all_ok, any_stalled, grooved_n, stalled_n
      from public.v7_movement_status(v_as_of) s
      join public.exercise_muscle_credits c on c.exercise = s.exercise and c.muscle = m.muscle
                                           and c.role in ('limiter', 'co_limiter')
     where s.in_program;
    movements := coalesce(mv, '[]'::jsonb);
    muscle_stalled := grooved_n > 0 and stalled_n = grooved_n;

    -- PROBE status (Part 5): one muscle at a time, 4 exposures held, 6-exposure wait after an MRV cut.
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
$$;

-- ---------------------------------------------------------------- stall cards (Part 5 checklist)
create or replace function public.v7_stall_cards(p_as_of date default null)
returns table (
  day_name text, exercise text, stopped_at int, step text, detail text,
  provisional boolean, rest_unchecked boolean, exposures int)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_as_of date := coalesce(p_as_of, public.local_today());
  v_global jsonb := public.v7_global(v_as_of);
  v_weight jsonb := public.v7_weight_trend(v_as_of);
  s record; w record;
  other text; n_lim int;
begin
  for s in select * from public.v7_movement_status(v_as_of) ms where ms.raw_streak >= 3 and ms.in_program loop
    day_name := s.day_name; exercise := s.exercise; exposures := s.raw_streak;
    provisional := not s.limiter_confirmed;

    select bool_or(e.in_recovery or e.time_off) as off, bool_or(not e.comparable) as not_comp,
           bool_or(not e.rest_checked) as unchecked
      into w
      from (select x.* from public.v7_exposures(v_as_of) x
             where x.day_name = s.day_name and x.exercise = s.exercise
             order by x.day desc limit s.raw_streak) e;
    rest_unchecked := coalesce(w.unchecked, true);

    select string_agg(o.exercise || ' (' || o.day_name || ')', ', ') into other
      from public.exercise_muscle_credits c
      join public.exercise_muscle_credits c2 on c2.muscle = c.muscle and c2.role in ('limiter', 'co_limiter')
      join public.v7_movement_status(v_as_of) o on o.exercise = c2.exercise
     where c.exercise = s.exercise and c.role in ('limiter', 'co_limiter')
       and not (o.exercise = s.exercise and o.day_name = s.day_name)
       and o.status in ('progressing', 'add_weight');
    select count(*) into n_lim from public.exercise_muscle_credits c
     where c.exercise = s.exercise and c.role in ('limiter', 'co_limiter');

    if w.off then
      stopped_at := 1; step := 'Time off';
      detail := 'Time off falls inside these exposures. The drop is the time off, not a stall. Log it and wait out the recovery window.';
    elsif w.not_comp then
      stopped_at := 2; step := 'Conditions changed';
      detail := 'Rest moved more than a minute from its usual inside these exposures, so they are not comparable. Start a new baseline.';
    elsif (v_global->>'global_stall')::boolean then
      stopped_at := 3; step := 'Global';
      detail := 'Half or more grooved movements are stalled, or progress has fallen 3 weeks running. That is CNS fatigue: a global signal gets a global response, not a per-muscle set cut.';
    elsif other is not null then
      stopped_at := 4; step := 'Muscle still progressing';
      detail := 'Another movement for the same muscle is progressing: ' || other || '. The muscle is not stalled. Don''t act.';
    elsif n_lim = 0 then
      stopped_at := 5; step := 'Coverage unknown';
      detail := 'No limiter is credited for this movement, so it is not known which muscle stalled. Confirm the limiter (Part 4).';
    else
      stopped_at := 6; step := 'MRV';
      detail := 'Covered, comparable, local, no time off, nothing else for the muscle progressing. Remove a set.'
        || coalesce(' Weight check: ' || (v_weight->>'flag') || '.', '');
    end if;
    return next;
  end loop;
end;
$$;

-- ---------------------------------------------------------------- coverage map (Part 3 actions)
create or replace function public.v7_coverage(p_as_of date default null)
returns table (
  action text, muscle text, display_name text, optional boolean,
  covered_by jsonb, in_program boolean, working_sets_28d bigint)
language sql
stable
set search_path = ''
as $$
  with d as (select coalesce(p_as_of, public.local_today()) as as_of),
  prog as (select distinct exercise from public.current_program_exercises)
  select a.action, a.muscle, a.display_name, a.optional,
         coalesce((select jsonb_agg(jsonb_build_object(
                     'exercise', ea.exercise, 'status', ea.status,
                     'in_program', ea.exercise in (select exercise from prog)) order by ea.exercise)
                     from public.exercise_actions ea where ea.action = a.action), '[]'::jsonb),
         exists (select 1 from public.exercise_actions ea
                  where ea.action = a.action and ea.exercise in (select exercise from prog)),
         (select count(*) from public.workout_sets ws
            join public.workout_sessions s on s.session_id = ws.session_id, d
           where not ws.is_warmup and s.day > d.as_of - 28 and s.day <= d.as_of
             and ws.exercise in (select ea.exercise from public.exercise_actions ea where ea.action = a.action))
    from public.actions a
   order by a.sort;
$$;

create or replace function public.v7_untracked_exercises()
returns table (exercise text)
language sql stable set search_path = '' as $$
  select distinct cp.exercise from public.current_program_exercises cp
   where not exists (select 1 from public.exercise_actions ea where ea.exercise = cp.exercise)
     and not exists (select 1 from public.exercise_muscle_credits c where c.exercise = cp.exercise and c.credit > 0);
$$;
