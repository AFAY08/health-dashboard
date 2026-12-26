-- What counts (the owner, 2026-12-13; ADR-095, a v7 amendment to Parts 6 and 8).
-- 1. A one-time reorder in the logger makes a lift not comparable only when a lift that trains one of its
--    muscles (the Part 4 ledger, credit > 0) now comes before it or no longer does. Calf Press before
--    Hamstring Curl changes nothing for either: both count and are judged.
-- 2. A program edit that moves a lift (or adds or removes one above it) never restarts its baseline, and
--    a logged order_change event restarts nothing: "once I get used to it nothing should've changed".
-- 3. A setup change restarts the best but not the 6-exposure grooved count; a form reset or a range
--    change still restarts both.
-- 4. A PR is a working set whose weight x reps beats the best set since the baseline. A weight step still
--    counts as progress, so adding weight never reads as a stall while the reps climb back.
-- The existing reorder flags are re-checked under rule 1 at the end. Additive: same signatures.

-- ---------------------------------------------------------------- 1. reorders: same muscle only
create or replace function public.workout_sync_order_flags(p_session uuid)
returns void language plpgsql set search_path = '' as $$
declare
  s public.workout_sessions;
  prog text[];
  moved text[] := '{}';
  changed text[];
  x text; i int; j int;
begin
  select * into s from public.workout_sessions where session_id = p_session;
  select coalesce(array_agg(e->>'name' order by (e->>'order')::int), '{}') into prog
    from public.program_versions p, jsonb_array_elements(p.payload->'days') d, jsonb_array_elements(d->'exercises') e
   where p.version = s.program_version and d->>'day' = s.day_name;
  if s.exercise_sequence is not null then
    foreach x in array s.exercise_sequence loop
      i := array_position(s.exercise_sequence, x);
      j := array_position(prog, x);
      -- What changed in front of it: lifts done before it that the program puts after it, and the reverse.
      changed := array(select y from unnest(s.exercise_sequence[1:i-1]) y except select y from unnest(prog[1:j-1]) y)
              || array(select y from unnest(prog[1:j-1]) y except select y from unnest(s.exercise_sequence[1:i-1]) y);
      -- Moved = one of them trains a muscle this lift trains (ADR-095).
      if exists (select 1 from public.exercise_muscle_credits a
                   join public.exercise_muscle_credits b on b.muscle = a.muscle
                  where a.exercise = x and a.credit > 0 and b.credit > 0 and b.exercise = any (changed)) then
        moved := moved || x;
      end if;
    end loop;
  end if;
  update public.data_flags f set cleared_at = now(), cleared_by = 'lifter',
         clear_note = case when s.exercise_sequence is null then 'Back in program order'
                           else 'No lift for the same muscle moved around it (ADR-095)' end
   where f.session_id = p_session and f.scope = 'exercise' and f.cleared_at is null
     and f.note = public.session_order_flag_note() and not (f.exercise = any (moved));
  insert into public.data_flags (scope, session_id, exercise, kind, effect, note, source)
  select 'exercise', p_session, m, 'other', 'not_comparable', public.session_order_flag_note(), 'lifter'
    from unnest(moved) m
   where not exists (select 1 from public.data_flags f where f.session_id = p_session and f.exercise = m
                       and f.cleared_at is null and f.note = public.session_order_flag_note());
end $$;

-- ---------------------------------------------------------------- 2-4. v7 exposures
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
             min(w.reps) as min_reps, max(w.reps) as max_reps,
             max(w.weight * w.reps) as top_load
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

-- ---------------------------------------------------------------- re-check the reorders already logged
do $$
declare r record;
begin
  for r in select session_id from public.workout_sessions where exercise_sequence is not null loop
    perform public.workout_sync_order_flags(r.session_id);
  end loop;
end $$;
