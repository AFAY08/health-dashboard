-- v7_muscles reads its inputs once (migration 20261211000003): the same rows as the previous body
-- (kept below as t.v7_muscles_ref, copied from 20261127000009), with no data, with training, for a past
-- date and with an MRV cut. With a probe running it differs only where ADR-091 says (one probe per day type,
-- migration 20261213000001): a muscle on another day type stays free. Run by scripts/db/test.sh on a throwaway DB.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create or replace function t.v7_muscles_ref(p_as_of date default null)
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

-- Rows compared as sets; a muscle's movements compared regardless of their order.
create function t.muscles_norm(p_rows jsonb) returns jsonb language sql as $$
  select coalesce(jsonb_agg(r - 'movements' || jsonb_build_object('movements',
           (select coalesce(jsonb_agg(e order by e::text), '[]'::jsonb) from jsonb_array_elements(r->'movements') e))
         order by r->>'muscle'), '[]'::jsonb)
    from jsonb_array_elements(p_rows) r;
$$;
create function t.muscles_same_but_probe(p_as_of date) returns boolean language sql as $$
  select t.muscles_norm((select jsonb_agg(to_jsonb(m) - 'probe') from public.v7_muscles(p_as_of) m))
       = t.muscles_norm((select jsonb_agg(to_jsonb(m) - 'probe') from t.v7_muscles_ref(p_as_of) m));
$$;
create function t.probe_of(p_muscle text) returns text language sql as $$
  select probe from public.v7_muscles(null) where muscle = p_muscle;
$$;
create function t.muscles_same(p_as_of date) returns boolean language sql as $$
  select t.muscles_norm((select jsonb_agg(to_jsonb(m)) from public.v7_muscles(p_as_of) m))
       = t.muscles_norm((select jsonb_agg(to_jsonb(m)) from t.v7_muscles_ref(p_as_of) m));
$$;

begin;
select t.as_owner(); set local role authenticated;
select t.assert(t.muscles_same(null), 'no training: same rows as before');
reset role;
select t.seed_program();
select t.sheet(public.local_today() + day_offset, ex) from t.workouts order by n;
select t.as_owner(); set local role authenticated;
select t.assert((select count(*) from public.v7_muscles(null)) = (select count(*) from public.muscles), 'one row per muscle');
select t.assert((select count(*) from public.v7_muscles(null) where movements <> '[]'::jsonb) > 0, 'the seeded lifts give some muscle movements');
select t.assert(t.muscles_same(null), 'with training: same rows as before');
select t.assert(t.muscles_same(public.local_today() - 20), 'a past date: same rows as before');
select t.assert(t.muscles_same(public.local_today() - 7), 'last week: same rows as before');
reset role;
insert into public.volume_changes (kind, muscle, day_name, exercise, started_on, sets_before, sets_after)
  values ('mrv_cut', 'chest', 'Anterior', 'Bench', public.local_today() - 3, 4, 3);
select t.as_owner(); set local role authenticated;
select t.assert(t.muscles_same(null), 'an MRV cut: same rows as before');
select t.assert((select probe from public.v7_muscles(null) where muscle = 'chest') like 'waiting after MRV cut: _ of 6 exposures', 'the cut is read');
reset role;
delete from public.volume_changes where kind = 'mrv_cut';
insert into public.volume_changes (kind, muscle, day_name, exercise, started_on, sets_before, sets_after)
  values ('probe', 'quads', 'Anterior', 'Barbell Squat', public.local_today() - 25, 2, 3);
select t.as_owner(); set local role authenticated;
select t.assert(t.muscles_same_but_probe(null), 'an active probe: every other column as before');
select t.assert(t.probe_of('quads') like 'probe%', 'the probe is read');
-- ADR-091: one probe per day type. Chest (Anterior) waits while Anterior runs one, as before.
select t.assert(t.probe_of('chest') = 'another probe is running (quads)', 'Anterior is taken: ' || t.probe_of('chest'));
reset role;
do $$ begin
  insert into public.volume_changes (kind, muscle, day_name, exercise, started_on, sets_before, sets_after)
    values ('probe', 'chest', 'Anterior', 'Bench', public.local_today() - 2, 2, 3);
  raise exception 'a second probe on one day type was accepted';
exception when unique_violation then null;
end $$;
-- The Anterior probe ends; one on Posterior leaves Anterior free.
update public.volume_changes set status = 'kept', ended_on = public.local_today() where muscle = 'quads';
insert into public.volume_changes (kind, muscle, day_name, exercise, started_on, sets_before, sets_after)
  values ('probe', 'lats', 'Posterior', 'Lat Pulldown', public.local_today() - 2, 2, 3);
select t.as_owner(); set local role authenticated;
select t.assert(t.probe_of('chest') not like 'another probe%', 'a Posterior probe leaves Anterior free: ' || t.probe_of('chest'));
reset role;
-- Two at once, one per day type.
insert into public.volume_changes (kind, muscle, day_name, exercise, started_on, sets_before, sets_after)
  values ('probe', 'quads', 'Anterior', 'Barbell Squat', public.local_today() - 2, 2, 3);
select t.as_owner(); set local role authenticated;
select t.assert(t.probe_of('quads') like 'probe active: _ of 4 exposures on Barbell Squat', 'two probes at once: ' || t.probe_of('quads'));
select t.assert(t.probe_of('lats') like 'probe%', 'the Posterior probe is still read: ' || t.probe_of('lats'));
reset role;
-- A running probe whose movement is a muscle's own limiter movement blocks it, whatever the day type.
update public.volume_changes set status = 'kept', ended_on = public.local_today() where muscle = 'quads' and status = 'active';
update public.volume_changes set exercise = 'Bench', muscle = 'triceps' where muscle = 'lats' and status = 'active';
select t.as_owner(); set local role authenticated;
select t.assert(t.probe_of('chest') = 'another probe is running (triceps)', 'a probe on a chest limiter movement blocks chest: ' || t.probe_of('chest'));
rollback;
