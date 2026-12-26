-- "In the program" means the program in force on the date being judged, not today's.
create or replace function public.v7_program_as_of(p_as_of date default null)
returns table (version text, day_name text, exercise text, ex_order int, sets int, rep_min int, rep_max int)
language sql stable set search_path = '' as $$
  select pe.version, pe.day_name, pe.exercise, pe.ex_order, pe.sets, pe.rep_min, pe.rep_max
    from public.program_exercises pe
   where pe.version = (
     select pv.version from public.program_versions pv
      where pv.applied_at < (coalesce(p_as_of, public.local_today()) + 1)::timestamp
                            at time zone (select value from public.app_config where key = 'timezone')
      order by pv.applied_at desc limit 1);
$$;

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
         exists (select 1 from public.v7_program_as_of(p_as_of) cp
                  where cp.day_name = l.day_name and cp.exercise = l.exercise)
    from last l join recent r using (day_name, exercise);
$$;

create or replace function public.v7_coverage(p_as_of date default null)
returns table (
  action text, muscle text, display_name text, optional boolean,
  covered_by jsonb, in_program boolean, working_sets_28d bigint)
language sql
stable
set search_path = ''
as $$
  with d as (select coalesce(p_as_of, public.local_today()) as as_of),
  prog as (select distinct exercise from public.v7_program_as_of(p_as_of))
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
  select distinct cp.exercise from public.v7_program_as_of(null) cp
   where not exists (select 1 from public.exercise_actions ea where ea.exercise = cp.exercise)
     and not exists (select 1 from public.exercise_muscle_credits c where c.exercise = cp.exercise and c.credit > 0);
$$;
