-- Data quality flags, coach actions (audited, undoable) and proposed corrections.
-- A flag marks data that shouldn't be judged normally:
--   effect 'not_comparable': it happened, but loads/values can't be compared (different gym,
--     estimated cable stack, new machine). Counts for volume, grooving and gaps; never sets a best,
--     never extends a stall, never says "add weight".
--   effect 'exclude': bad data (typo, device glitch, partial log). Dropped from v7, volume and averages.
-- Flags carry no foreign key to sessions: a resent session keeps its id, so flags survive re-ingest.

create table public.data_flags (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('session', 'exercise', 'set', 'metric', 'sleep', 'day')),
  session_id uuid,
  exercise text,
  set_no int,
  is_warmup boolean,
  day date,
  metric text,
  kind text not null check (kind in ('different_gym', 'different_equipment', 'estimated_load', 'form_change',
                                     'partial_log', 'device_error', 'bad_reading', 'typo', 'other')),
  effect text not null check (effect in ('not_comparable', 'exclude')),
  note text not null default '',
  source text not null check (source in ('lifter', 'coach', 'sheet')),
  analysis_id uuid references public.analyses (id) on delete set null,
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  cleared_by text check (cleared_by in ('lifter', 'coach')),
  clear_note text,
  check (
    (scope = 'session' and session_id is not null) or
    (scope = 'exercise' and session_id is not null and exercise is not null) or
    (scope = 'set' and session_id is not null and exercise is not null and set_no is not null) or
    (scope = 'metric' and day is not null and metric is not null) or
    (scope in ('sleep', 'day') and day is not null))
);
create index data_flags_session on public.data_flags (session_id) where cleared_at is null;
create index data_flags_day on public.data_flags (day) where cleared_at is null;

create function public.flag_excludes_set(p_session uuid, p_exercise text, p_set int, p_warmup boolean)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.data_flags f
     where f.cleared_at is null and f.effect = 'exclude' and f.session_id = p_session
       and (f.scope = 'session'
            or (f.scope = 'exercise' and f.exercise = p_exercise)
            or (f.scope = 'set' and f.exercise = p_exercise and f.set_no = p_set and coalesce(f.is_warmup, false) = p_warmup)));
$$;

create function public.flag_not_comparable(p_session uuid, p_exercise text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.data_flags f
     where f.cleared_at is null and f.effect = 'not_comparable' and f.session_id = p_session
       and (f.scope = 'session' or f.exercise = p_exercise));
$$;

create function public.flag_excludes_metric(p_day date, p_metric text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.data_flags f
     where f.cleared_at is null and f.effect = 'exclude' and f.day = p_day
       and (f.scope = 'day'
            or (f.scope = 'metric' and f.metric = p_metric)
            or (f.scope = 'sleep' and p_metric = 'sleep_total_hr')));
$$;

-- ---------------------------------------------------------------- v7 respects flags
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
  v_flagged boolean;
begin
  for r in
    with w as (
      select ws.*, s.day, s.day_name, s.sent_at, s.program_version
        from public.workout_sets ws
        join public.workout_sessions s on s.session_id = ws.session_id
       where not ws.is_warmup and s.day <= v_as_of
         and not public.flag_excludes_set(ws.session_id, ws.exercise, ws.set_no, ws.is_warmup)),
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
    -- DATA FLAG (not comparable): different gym/equipment, estimated loads...
    v_flagged := public.flag_not_comparable(r.session_id, r.exercise);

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

    -- A flagged exposure happened (it counts for grooving, gaps and volume) but its loads can't be
    -- judged: it never sets a best, never extends or resets a stall, never says top of range.
    if v_flagged then
      in_recovery := rec_left > 0;
      rest_usual := null; rest_checked := false; comparable := false;
      all_ge_min := null; top_of_range := null; beats_best := null;
      learning := k_groove <= 6;
      day_name := r.day_name; exercise := r.exercise; session_id := r.session_id; day := r.day;
      ex_order := r.ex_order; n_sets := r.n_sets; top_weight := r.top_weight; reps_at_top := r.reps_at_top;
      rep_min := r.rep_min; rep_max := r.rep_max; rest_med := r.rest_med;
      best_top := b_top; best_reps := b_reps;
      return next;
      prev_day := r.day; prev_order := r.ex_order;
      continue;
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

create or replace view public.v7_set_credits with (security_invoker = true) as
select ws.session_id, s.day, date_trunc('week', s.day)::date as week, s.day_name,
       ws.exercise, ws.set_no, c.muscle, c.role, c.credit, c.status
  from public.workout_sets ws
  join public.workout_sessions s on s.session_id = ws.session_id
  join public.exercise_muscle_credits c on c.exercise = ws.exercise
 where not ws.is_warmup and c.credit > 0
   and not public.flag_excludes_set(ws.session_id, ws.exercise, ws.set_no, ws.is_warmup);

-- Metrics usable for analysis: no outliers, nothing in progress, nutrition only on complete days,
-- nothing flagged 'exclude'.
create or replace view public.metrics_counted with (security_invoker = true) as
select m.day, m.metric, m.value, m.unit, k.category
from public.daily_metrics m
join public.metric_catalog k on k.metric = m.metric
join public.day_status s on s.day = m.day
where not m.is_outlier
  and s.status <> 'in_progress'
  and (k.category <> 'nutrition' or s.status = 'complete')
  and not public.flag_excludes_metric(m.day, m.metric);

-- ---------------------------------------------------------------- corrections (proposed, lifter approves)
create table public.data_corrections (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('coach', 'lifter')),
  analysis_id uuid references public.analyses (id) on delete set null,
  session_id uuid not null,
  exercise text not null,
  set_no int not null,
  is_warmup boolean not null default false,
  field text not null check (field in ('weight', 'reps', 'rir', 'rest_min')),
  old_value numeric,
  new_value numeric not null,
  reason text not null check (length(trim(reason)) > 0),
  status text not null default 'proposed' check (status in ('proposed', 'applied', 'rejected')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- ---------------------------------------------------------------- coach action log
create table public.coach_actions (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete set null,
  action text not null check (action in ('flag_data', 'clear_flag', 'set_day_status', 'propose_correction')),
  payload jsonb not null,
  target_id text,
  reason text not null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by text check (undone_by in ('lifter'))
);
create index coach_actions_created on public.coach_actions (created_at desc);

-- One coach action. Validates, applies, logs. Raises on anything invalid (the whole submit rolls back).
create function public.apply_coach_action(p_analysis_id uuid, p_a jsonb)
returns void language plpgsql set search_path = '' as $$
declare
  v_kind text := p_a->>'action';
  v_reason text := nullif(trim(coalesce(p_a->>'reason', '')), '');
  v_id uuid;
  v_prev text;
  v_old numeric;
begin
  if v_reason is null then raise exception 'coach action %: reason is required', v_kind; end if;
  if v_kind = 'flag_data' then
    insert into public.data_flags (scope, session_id, exercise, set_no, is_warmup, day, metric, kind, effect, note, source, analysis_id)
    values (p_a->>'scope', nullif(p_a->>'session_id', '')::uuid, nullif(p_a->>'exercise', ''), (p_a->>'set_no')::int,
            coalesce((p_a->>'is_warmup')::boolean, false), (p_a->>'day')::date, nullif(p_a->>'metric', ''),
            p_a->>'kind', p_a->>'effect', v_reason, 'coach', p_analysis_id)
    returning id into v_id;
    insert into public.coach_actions (analysis_id, action, payload, target_id, reason) values (p_analysis_id, v_kind, p_a, v_id::text, v_reason);
  elsif v_kind = 'clear_flag' then
    update public.data_flags set cleared_at = now(), cleared_by = 'coach', clear_note = v_reason
     where id = (p_a->>'flag_id')::uuid and cleared_at is null;
    if not found then raise exception 'clear_flag: no active flag %', p_a->>'flag_id'; end if;
    insert into public.coach_actions (analysis_id, action, payload, target_id, reason) values (p_analysis_id, v_kind, p_a, p_a->>'flag_id', v_reason);
  elsif v_kind = 'set_day_status' then
    if coalesce(p_a->>'status', '') not in ('complete', 'incomplete', 'auto') then
      raise exception 'set_day_status: status must be complete, incomplete or auto';
    end if;
    select status into v_prev from public.day_overrides where day = (p_a->>'day')::date;
    if p_a->>'status' = 'auto' then
      delete from public.day_overrides where day = (p_a->>'day')::date;
    else
      insert into public.day_overrides (day, status, updated_at) values ((p_a->>'day')::date, p_a->>'status', now())
      on conflict (day) do update set status = excluded.status, updated_at = now();
    end if;
    insert into public.coach_actions (analysis_id, action, payload, target_id, reason)
    values (p_analysis_id, v_kind, p_a || jsonb_build_object('previous', v_prev), p_a->>'day', v_reason);
  elsif v_kind = 'propose_correction' then
    if coalesce(p_a->>'field', '') not in ('weight', 'reps', 'rir', 'rest_min') then
      raise exception 'propose_correction: field must be weight, reps, rir or rest_min';
    end if;
    execute format('select %I from public.workout_sets where session_id = $1 and exercise = $2 and set_no = $3 and is_warmup = $4',
                   p_a->>'field')
      into v_old using (p_a->>'session_id')::uuid, p_a->>'exercise', (p_a->>'set_no')::int, coalesce((p_a->>'is_warmup')::boolean, false);
    if not found then raise exception 'propose_correction: no such set'; end if;
    insert into public.data_corrections (source, analysis_id, session_id, exercise, set_no, is_warmup, field, old_value, new_value, reason)
    values ('coach', p_analysis_id, (p_a->>'session_id')::uuid, p_a->>'exercise', (p_a->>'set_no')::int,
            coalesce((p_a->>'is_warmup')::boolean, false), p_a->>'field', v_old, (p_a->>'new_value')::numeric, v_reason)
    returning id into v_id;
    insert into public.coach_actions (analysis_id, action, payload, target_id, reason) values (p_analysis_id, v_kind, p_a, v_id::text, v_reason);
  else
    raise exception 'unknown coach action %', v_kind;
  end if;
end;
$$;

-- submit_coach_analysis gains p_coach.actions (applied in the same transaction).
create or replace function public.submit_coach_analysis(
  p_through date, p_generated_at timestamptz, p_output jsonb, p_model text,
  p_philosophy_version text, p_proposals jsonb, p_coach jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_c jsonb;
  v_n int := 0;
begin
  v_id := public.submit_analysis(p_through, p_generated_at, p_output, p_model, p_philosophy_version, p_proposals);
  if p_coach is null or jsonb_typeof(p_coach) <> 'object' then
    return v_id;
  end if;

  if coalesce(trim(p_coach->>'memory_md'), '') <> '' then
    insert into public.coach_memory (analysis_id, content) values (v_id, p_coach->>'memory_md');
  end if;

  if coalesce(trim(p_coach->>'weekly_review_md'), '') <> '' then
    insert into public.coach_reviews (week_start, analysis_id, content)
    values (date_trunc('week', p_through)::date, v_id, p_coach->>'weekly_review_md')
    on conflict (week_start) do update set analysis_id = excluded.analysis_id, content = excluded.content, created_at = now();
  end if;

  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'commitment_updates', '[]'::jsonb)) loop
    if coalesce(v_c->>'status', '') not in ('done', 'missed', 'dropped', 'skipped', 'open') then
      raise exception 'commitment update: status must be done, missed, skipped, dropped or open';
    end if;
    update public.coach_commitments
       set outcome = coalesce(nullif(v_c->>'outcome', ''), outcome),
           status = case when status = 'open' then v_c->>'status' else status end,
           status_source = case when status = 'open' and v_c->>'status' <> 'open' then 'coach' else status_source end,
           status_at = case when status = 'open' and v_c->>'status' <> 'open' then now() else status_at end
     where id = (v_c->>'id')::uuid;
    if not found then
      raise exception 'commitment update: unknown id %', v_c->>'id';
    end if;
  end loop;

  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'commitments', '[]'::jsonb)) loop
    v_n := v_n + 1;
    if v_n > 3 then
      raise exception 'at most 3 new commitments per run';
    end if;
    if (v_c->>'check_on')::date < p_through then
      raise exception 'commitment check_on must be on or after through_date';
    end if;
    insert into public.coach_commitments (analysis_id, created_on, domain, area_id, text, target, check_on)
    values (v_id, p_through + 1, v_c->>'domain', nullif(v_c->>'area_id', '')::uuid,
            v_c->>'text', v_c->>'target', (v_c->>'check_on')::date);
  end loop;

  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'actions', '[]'::jsonb)) loop
    perform public.apply_coach_action(v_id, v_c);
  end loop;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------- lifter: undo and decide (owner only)
create function public.undo_coach_action(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  select * into a from public.coach_actions where id = p_id and undone_at is null for update;
  if not found then raise exception 'no such action, or already undone'; end if;
  if a.action = 'flag_data' then
    update public.data_flags set cleared_at = now(), cleared_by = 'lifter', clear_note = 'undone by lifter'
     where id = a.target_id::uuid and cleared_at is null;
  elsif a.action = 'clear_flag' then
    update public.data_flags set cleared_at = null, cleared_by = null, clear_note = null where id = a.target_id::uuid;
  elsif a.action = 'set_day_status' then
    if a.payload->>'previous' is null then
      delete from public.day_overrides where day = (a.target_id)::date;
    else
      insert into public.day_overrides (day, status, updated_at) values ((a.target_id)::date, a.payload->>'previous', now())
      on conflict (day) do update set status = excluded.status, updated_at = now();
    end if;
  elsif a.action = 'propose_correction' then
    update public.data_corrections set status = 'rejected', decided_at = now() where id = a.target_id::uuid and status = 'proposed';
  end if;
  update public.coach_actions set undone_at = now(), undone_by = 'lifter' where id = p_id;
end;
$$;

-- Approve applies the value to workout_sets. Note: re-sending that session from the sheet overwrites it.
create function public.decide_correction(p_id uuid, p_approve boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  select * into c from public.data_corrections where id = p_id and status = 'proposed' for update;
  if not found then raise exception 'no proposed correction %', p_id; end if;
  if p_approve then
    execute format('update public.workout_sets set %I = $1 where session_id = $2 and exercise = $3 and set_no = $4 and is_warmup = $5', c.field)
      using c.new_value, c.session_id, c.exercise, c.set_no, c.is_warmup;
  end if;
  update public.data_corrections set status = case when p_approve then 'applied' else 'rejected' end, decided_at = now() where id = p_id;
end;
$$;

-- ---------------------------------------------------------------- security
do $$
declare t text;
begin
  foreach t in array array['data_flags', 'data_corrections', 'coach_actions']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;

-- The lifter flags and clears from the dashboard.
grant insert (scope, session_id, exercise, set_no, is_warmup, day, metric, kind, effect, note, source) on public.data_flags to authenticated;
grant update (cleared_at, cleared_by, clear_note) on public.data_flags to authenticated;
create policy owner_insert on public.data_flags for insert to authenticated
  with check ((select public.is_owner()) and source = 'lifter');
create policy owner_update on public.data_flags for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));

revoke execute on function public.apply_coach_action(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.flag_excludes_set(uuid, text, int, boolean), public.flag_not_comparable(uuid, text),
  public.flag_excludes_metric(date, text) from anon;
revoke execute on function public.undo_coach_action(uuid), public.decide_correction(uuid, boolean) from public, anon;
grant execute on function public.undo_coach_action(uuid), public.decide_correction(uuid, boolean) to authenticated;
