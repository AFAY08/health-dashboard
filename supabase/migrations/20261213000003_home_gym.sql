-- Home and college gyms (ADR-096): the same program at two gyms whose machines load differently. Additive only.
--
-- 1. One toggle (gym_settings, Settings → Profile): the gym the owner is training at now. A session
--    started is saved at that gym (workout_sessions.gym defaults to current_gym()).
-- 2. A checkbox per exercise (exercise_catalog.home_differs, Settings → Training program → Exercises):
--    "Different machine at home". Unset = the name rule: barbell and dumbbell lifts are the same at both
--    gyms; Bench, SLDL and the wrist lifts are barbell too (the owner), so they are seeded unchecked.
-- 3. A ratio per checked lift (gym_ratios): the first time a lift is done at the other gym, its e1RM
--    (Epley with RIR, as in workout_set_metrics) is set equal to the latest session before it at the first
--    gym. The anchor is the better of the first two sessions at the other gym (the owner chose it); with
--    one session it is provisional. Ratio = home e1RM / college e1RM, fixed from then on.
-- 4. Nothing logged is rewritten. Weights are converted on read into the toggle's gym: in
--    workout_set_metrics (so the coach, the logger's history, the charts, PRs, goals and compare all
--    see one history per lift) and in v7_exposures. The raw number is kept as logged_weight /
--    logged_top_weight for the day page. Unchecked lifts and lifts without a ratio have a factor of 1.
-- 5. The two calibration sessions are not judged: the one that isn't the anchor is not comparable, and
--    the anchor sets the numbers but is never a PR or a beat (gym_role). Going home is not a regression
--    and coming back is not a jump.

-- ---------------------------------------------------------------- 1. the toggle
create table public.gym_settings (
  id smallint primary key default 1 check (id = 1),
  current_gym text not null default 'college' check (current_gym in ('college', 'home')),
  updated_at timestamptz not null default now()
);
insert into public.gym_settings (id) values (1);
alter table public.gym_settings enable row level security;
revoke all on public.gym_settings from anon;
revoke insert, update, delete, truncate on public.gym_settings from authenticated;
grant select on public.gym_settings to authenticated;
create policy owner_read on public.gym_settings for select to authenticated using ((select public.is_owner()));

-- Runs as the caller: a stranger can't read the row and gets the default.
create or replace function public.current_gym() returns text
language sql stable set search_path = '' as $$
  select coalesce((select g.current_gym from public.gym_settings g where g.id = 1), 'college');
$$;

-- ---------------------------------------------------------------- 2. the session's gym
alter table public.workout_sessions add column gym text not null default 'college'
  check (gym in ('college', 'home'));
alter table public.workout_sessions alter column gym set default public.current_gym();

-- ---------------------------------------------------------------- 3. the checkbox
alter table public.exercise_catalog add column home_differs boolean;
insert into public.exercise_catalog (name, home_differs)
values ('Bench', false), ('SLDL', false), ('Wrist Curl', false), ('Wrist Extension', false)
on conflict (name) do update set home_differs = excluded.home_differs;

create or replace function public.exercise_home_differs(p_name text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select c.home_differs from public.exercise_catalog c where c.name = p_name),
                  not (lower(coalesce(p_name, '')) ~ '(barbell|dumbbell)'));
$$;

-- ---------------------------------------------------------------- 4. the ratios
create or replace function public.gym_ratios()
returns table (exercise text, ratio numeric, anchor_gym text, ref_session uuid, ref_day date,
               anchor_session uuid, anchor_day date, cal_sessions uuid[], provisional boolean)
language sql stable set search_path = '' as $$
  with two as (select count(distinct s.gym) > 1 as ok from public.workout_sessions s),
  lifts as (
    select x.exercise from (select distinct ws.exercise from public.workout_sets ws where (select ok from two)) x
     where public.exercise_home_differs(x.exercise)),
  sess as (
    select ws.exercise, ws.session_id, s.day, coalesce(s.started_at, s.sent_at) as at, s.gym,
           max(round(ws.weight * (1 + (ws.reps + coalesce(ws.rir, 0)) / 30.0), 1)) as e1rm
      from public.workout_sets ws
      join public.workout_sessions s on s.session_id = ws.session_id
      join lifts l on l.exercise = ws.exercise
     where not ws.is_warmup and ws.weight > 0
       and not public.flag_excludes_set(ws.session_id, ws.exercise, ws.set_no, ws.is_warmup)
       and not public.flag_not_comparable(ws.session_id, ws.exercise)
     group by 1, 2, 3, 4, 5),
  ordered as (
    select x.*, first_value(x.gym) over w as first_gym, row_number() over w as rn
      from sess x window w as (partition by x.exercise order by x.day, x.at, x.session_id)),
  b as (
    select o.*, row_number() over (partition by o.exercise order by o.rn) as brn
      from ordered o where o.gym <> o.first_gym),
  first_b as (select b.exercise, min(b.rn) as rn from b group by 1),
  ref as (
    select distinct on (o.exercise) o.exercise, o.session_id, o.day, o.e1rm
      from ordered o join first_b f on f.exercise = o.exercise
     where o.rn < f.rn
     order by o.exercise, o.rn desc),
  anchor as (
    select distinct on (b.exercise) b.exercise, b.session_id, b.day, b.e1rm, b.gym
      from b where b.brn <= 2
     order by b.exercise, b.e1rm desc, b.brn),
  cal as (
    select b.exercise, array_agg(b.session_id order by b.brn) as ids, count(*) as n
      from b where b.brn <= 2 group by 1)
  select a.exercise,
         round(case when a.gym = 'home' then a.e1rm / r.e1rm else r.e1rm / a.e1rm end, 4),
         a.gym, r.session_id, r.day, a.session_id, a.day, c.ids, c.n < 2
    from anchor a
    join ref r on r.exercise = a.exercise
    join cal c on c.exercise = a.exercise
   where a.e1rm > 0 and r.e1rm > 0;
$$;

-- The multiplier from a weight logged at p_from to the same effort at p_to.
create or replace function public.gym_factor(p_ratio numeric, p_from text, p_to text) returns numeric
language sql immutable set search_path = '' as $$
  select case when p_ratio is null or p_ratio <= 0 or p_from is null or p_to is null or p_from = p_to then 1::numeric
              when p_to = 'home' then p_ratio
              else 1 / p_ratio end;
$$;

-- ---------------------------------------------------------------- 5. the views, converted
-- Same columns in the same order (weight, tonnage and e1rm now in the toggle's gym), plus gym,
-- logged_weight (the number typed) and gym_role ('anchor' / 'calibration' for the first two sessions
-- at the other gym on a checked lift).
create or replace view public.workout_set_metrics with (security_invoker = true) as
select ws.session_id, s.day, s.day_name, ws.exercise, ws.exercise_order, ws.set_no,
  case when f.f = 1 then ws.weight else round(ws.weight * f.f, 2) end as weight,
  ws.reps, ws.rir, ws.unilateral, ws.note,
  case when f.f = 1 then ws.weight * ws.reps * (case when ws.unilateral then 2 else 1 end)
       else round(ws.weight * f.f * ws.reps * (case when ws.unilateral then 2 else 1 end), 1) end as tonnage,
  round(ws.weight * f.f * (1 + (ws.reps + coalesce(ws.rir, 0)) / 30.0), 1) as e1rm,
  ws.is_warmup, ws.rest_min,
  coalesce((s.day + s.start_time) at time zone 'America/New_York', s.started_at) as session_started,
  s.gym,
  ws.weight as logged_weight,
  case when ws.session_id = g.anchor_session then 'anchor'
       when ws.session_id = any(g.cal_sessions) then 'calibration' end as gym_role
from public.workout_sets ws
join public.workout_sessions s on s.session_id = ws.session_id
left join public.gym_ratios() g on g.exercise = ws.exercise
cross join (select public.current_gym() as cur) c
cross join lateral (select public.gym_factor(g.ratio, s.gym, c.cur) as f) f;

create or replace view public.exercise_session_summary with (security_invoker = true) as
select session_id, day, day_name, exercise, min(exercise_order) as exercise_order, count(*) as sets,
  max(weight) as top_weight, max(e1rm) as best_e1rm, sum(tonnage) as tonnage,
  round(avg(rir), 1) as avg_rir, round(avg(rest_min), 1) as avg_rest,
  min(gym) as gym, max(logged_weight) as logged_top_weight
from public.workout_set_metrics where not is_warmup group by session_id, day, day_name, exercise;
revoke all on public.workout_set_metrics, public.exercise_session_summary from anon;
grant select on public.workout_set_metrics, public.exercise_session_summary to authenticated, service_role;

-- ---------------------------------------------------------------- 6. v7 on the converted history
-- Copied from 20261213000002 with three changes: weights are converted (as in workout_set_metrics), a
-- calibration session that isn't the anchor is judged like a not-comparable one, and the anchor sets
-- the numbers but is never a beat.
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
  prev_day date;
  b_top numeric; b_reps int; b_load numeric;
  rests numeric[];
  rec_left int; pre_top numeric; pre_reps int;
  ev_groove boolean; ev_any boolean; journal_off boolean; matches boolean; stepped boolean; rest_ok boolean;
  v_flagged boolean;
begin
  for r in
    with g as materialized (select * from public.gym_ratios()),
    w as (
      select ws.session_id, ws.exercise, ws.exercise_order, ws.set_no, ws.reps, ws.rest_min,
             case when f.f = 1 then ws.weight else round(ws.weight * f.f, 2) end as weight,
             s.day, s.day_name, s.sent_at, s.program_version,
             case when ws.session_id = g.anchor_session then 'anchor'
                  when ws.session_id = any(g.cal_sessions) then 'calibration' end as gym_role
        from public.workout_sets ws
        join public.workout_sessions s on s.session_id = ws.session_id
        left join g on g.exercise = ws.exercise
        cross join (select public.current_gym() as cur) c
        cross join lateral (select public.gym_factor(g.ratio, s.gym, c.cur) as f) f
       where not ws.is_warmup and s.day <= v_as_of
         and not public.flag_excludes_set(ws.session_id, ws.exercise, ws.set_no, ws.is_warmup)),
    agg as (
      select w.session_id, w.day, w.day_name, w.sent_at, w.program_version, w.exercise,
             min(w.exercise_order) as ex_order, count(*)::int as n_sets, max(w.weight) as top_weight,
             (percentile_cont(0.5) within group (order by w.rest_min)
                filter (where w.rest_min is not null))::numeric as rest_med,
             min(w.reps) as min_reps, max(w.reps) as max_reps,
             max(w.weight * w.reps) as top_load, max(w.gym_role) as gym_role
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
      k_groove := 0; k_baseline := 0; prev_day := null;
      b_top := null; b_reps := null; b_load := null; rests := '{}'; stall_streak := 0; raw_streak := 0; rec_left := 0;
    end if;

    -- Movement events since the previous exposure (Part 6 FORM RESET, Part 5 step 2), as amended by
    -- ADR-095: a form reset or a range change restarts the best and the grooved count; a setup change
    -- restarts the best only; an order change restarts nothing (a program edit that moves a lift keeps it).
    select coalesce(bool_or(e.kind in ('form_reset', 'range_change')), false),
           coalesce(bool_or(e.kind in ('form_reset', 'setup_change', 'range_change')), false)
      into ev_groove, ev_any
      from public.movement_events e
     where e.exercise = r.exercise and (e.day_name is null or e.day_name = r.day_name)
       and e.day <= r.day and (prev_day is null or e.day > prev_day);

    if ev_groove then k_groove := 0; end if;
    if ev_any then
      k_baseline := 0; b_top := null; b_reps := null; b_load := null; rests := '{}';
      stall_streak := 0; raw_streak := 0; rec_left := 0;
    end if;
    k_groove := k_groove + 1;
    k_baseline := k_baseline + 1;
    -- DATA FLAG (not comparable): different gym/equipment, estimated loads... and the home-gym
    -- calibration session that isn't the anchor (ADR-096).
    v_flagged := public.flag_not_comparable(r.session_id, r.exercise) or r.gym_role = 'calibration';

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
      prev_day := r.day;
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
    -- ADR-095: a PR is a working set whose weight x reps beats the best set since the baseline. A weight
    -- step (heavier with every set in range, or more reps at the top weight) still counts as progress, so
    -- adding weight is never read as a stall while the reps climb back.
    if b_top is null then
      beats_best := null;
      b_top := r.top_weight; b_reps := r.reps_at_top; b_load := r.top_load;
    else
      stepped := (r.top_weight > b_top and coalesce(all_ge_min, true))
              or (r.top_weight = b_top and r.reps_at_top > b_reps);
      beats_best := stepped or r.top_load > coalesce(b_load, 0);
      if stepped then b_top := r.top_weight; b_reps := r.reps_at_top; end if;
      if r.top_load > coalesce(b_load, 0) then b_load := r.top_load; end if;
    end if;
    -- ADR-096: the home-gym anchor set the conversion (its e1RM equals the session before it), so it
    -- can't beat or miss anything: it is where the new gym's numbers start.
    if r.gym_role = 'anchor' then beats_best := null; end if;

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

    prev_day := r.day;
  end loop;
end;
$$;

-- ---------------------------------------------------------------- 7. owner actions
-- The toggle. A session started today and not yet submitted follows it (flipped on the way in).
create or replace function public.gym_set(p_gym text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if p_gym is null or p_gym not in ('college', 'home') then raise exception 'Pick college or home'; end if;
  insert into public.gym_settings (id, current_gym, updated_at) values (1, p_gym, now())
  on conflict (id) do update set current_gym = excluded.current_gym, updated_at = now();
  update public.workout_sessions set gym = p_gym
   where source = 'dashboard' and finished_at is null and day = public.local_today() and gym <> p_gym;
  return p_gym;
end;
$$;

-- Fix a session's gym afterwards, like its date.
create or replace function public.workout_set_gym(p_session uuid, p_gym text) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  if p_gym is null or p_gym not in ('college', 'home') then raise exception 'Pick college or home'; end if;
  if s.gym = p_gym then return; end if;
  update public.workout_sessions set gym = p_gym where session_id = p_session;
  perform public.workout_touch(p_session);
end;
$$;

-- The checkbox. Returns whether it changed.
create or replace function public.exercise_set_home_differs(p_name text, p_differs boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if p_name is null or trim(p_name) = '' or p_differs is null then raise exception 'Pick an exercise'; end if;
  if public.exercise_home_differs(p_name) = p_differs then return false; end if;
  insert into public.exercise_catalog (name, home_differs) values (p_name, p_differs)
  on conflict (name) do update set home_differs = excluded.home_differs;
  return true;
end;
$$;

-- Everything the dashboard and the coach need, read once: the toggle and each lift's checkbox and ratio.
create or replace function public.gym_state() returns jsonb
language sql stable set search_path = '' as $$
  with g as materialized (select * from public.gym_ratios()),
  names as (
    select cp.exercise as name from public.v7_program_as_of(null) cp
    union select g.exercise from g)
  select jsonb_build_object(
    'gym', public.current_gym(),
    'updated_at', (select s.updated_at from public.gym_settings s where s.id = 1),
    'lifts', coalesce((
      select jsonb_object_agg(n.name, jsonb_build_object(
               'differs', public.exercise_home_differs(n.name),
               'ratio', g.ratio, 'provisional', g.provisional, 'anchor_gym', g.anchor_gym,
               'ref_day', g.ref_day, 'anchor_day', g.anchor_day))
        from names n left join g on g.exercise = n.name), '{}'::jsonb));
$$;

revoke execute on function public.gym_set(text), public.workout_set_gym(uuid, text),
  public.exercise_set_home_differs(text, boolean) from public, anon;
grant execute on function public.gym_set(text), public.workout_set_gym(uuid, text),
  public.exercise_set_home_differs(text, boolean) to authenticated;
revoke execute on function public.gym_state(), public.gym_ratios(), public.current_gym(),
  public.exercise_home_differs(text), public.gym_factor(numeric, text, text) from anon;
grant execute on function public.gym_state(), public.gym_ratios(), public.current_gym(),
  public.exercise_home_differs(text), public.gym_factor(numeric, text, text) to authenticated, service_role;
