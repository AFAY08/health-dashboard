-- Coach review + logger upgrades (ADR-016).
-- 1. Workout clock: started_at (set by Start when the session is today) and duration_min (set by
--    Finish, editable). Back-logged sessions have no clock: duration stays null unless typed.
-- 2. Warmups store weight and reps only (no RIR, rest or note).
-- 3. Exercise notes: plain-text "how I do it" per exercise, read by the coach. A real technique
--    change logs a v7 form_reset (new baseline), like a setup change in the program editor.
-- 4. The coach reviews every detector flag it was shown (agree / disagree / context) and may raise
--    up to 3 flags of its own (coach_notices, each pointing at real rows). A disagreement waits in
--    the Today check-in for the owner: Check is right / Coach is right. Undecided = the check stands.
-- 5. Up to 5 coach questions per run (was 3).

-- ---------------------------------------------------------------- 1. workout clock
alter table public.workout_sessions
  add column started_at timestamptz,
  add column duration_min numeric check (duration_min is null or (duration_min > 0 and duration_min <= 600));

create or replace function public.workout_start(p_day date, p_day_name text, p_start_time time default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_version text;
  v_open record;
  v_id uuid := gen_random_uuid();
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if p_day is null or p_day > public.local_today() then raise exception 'Pick today or an earlier day'; end if;
  select version into v_version from public.program_versions order by applied_at desc limit 1;
  if v_version is null then raise exception 'There is no program yet'; end if;
  if not exists (select 1 from public.program_versions p, jsonb_array_elements(p.payload->'days') d
                  where p.version = v_version and d->>'day' = p_day_name) then
    raise exception '% is not a day in the current program', coalesce(p_day_name, 'That');
  end if;

  select session_id, day, day_name into v_open from public.workout_sessions
   where source = 'dashboard' and finished_at is null;
  if found then
    if v_open.day = p_day and v_open.day_name = p_day_name then return v_open.session_id; end if;
    raise exception 'Finish or delete the open % session first', v_open.day_name;
  end if;
  if exists (select 1 from public.workout_sessions where day = p_day and day_name = p_day_name) then
    raise exception '% on % is already logged. Open it from the list to edit it', p_day_name, to_char(p_day, 'Mon FMDD');
  end if;

  insert into public.workout_sessions (session_id, day, day_name, program_version, session_note, sent_at,
                                       raw_file_id, source_modified_time, start_time, source, started_at)
  values (v_id, p_day, p_day_name, v_version, nullif(trim(p_note), ''), now(), null, now(), p_start_time, 'dashboard',
          case when p_day = public.local_today() then now() end);
  return v_id;
end;
$$;

create or replace function public.workout_finish(p_session uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.workout_sessions := public.workout_own_session(p_session);
  v_min numeric;
begin
  if not exists (select 1 from public.workout_sets where session_id = p_session and not is_warmup) then
    raise exception 'Log at least one working set before finishing';
  end if;
  if s.finished_at is null then
    v_min := round((extract(epoch from now() - s.started_at) / 60)::numeric, 1);
    update public.workout_sessions
       set finished_at = now(), sent_at = now(),
           -- A clock left running for more than 10 hours wasn't a workout: leave it for the owner to type.
           duration_min = coalesce(duration_min, case when v_min > 0 and v_min <= 600 then v_min end)
     where session_id = p_session;
  end if;
  perform public.workout_touch(p_session);
end;
$$;

drop function public.workout_update_session(uuid, date, time, text);
create function public.workout_update_session(p_session uuid, p_day date, p_start_time time, p_note text, p_duration_min numeric default null)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  if p_day is null or p_day > public.local_today() then raise exception 'Pick today or an earlier day'; end if;
  if p_duration_min is not null and (p_duration_min <= 0 or p_duration_min > 600) then
    raise exception 'Duration must be 1-600 minutes';
  end if;
  if p_day <> s.day and exists (select 1 from public.workout_sessions
                                 where day = p_day and day_name = s.day_name and session_id <> p_session) then
    raise exception '% on % is already logged', s.day_name, to_char(p_day, 'Mon FMDD');
  end if;
  update public.workout_sessions set day = p_day, start_time = p_start_time, session_note = nullif(trim(p_note), ''),
                                     duration_min = p_duration_min
   where session_id = p_session;
  perform public.workout_touch(p_session);
end;
$$;
revoke execute on function public.workout_update_session(uuid, date, time, text, numeric) from public, anon;
grant execute on function public.workout_update_session(uuid, date, time, text, numeric) to authenticated;

-- ---------------------------------------------------------------- 2. warmups: weight and reps only
create or replace function public.workout_save_set(
  p_session uuid, p_exercise text, p_warmup boolean, p_set int,
  p_weight numeric, p_reps int, p_rir int default null, p_rest_min numeric default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  s public.workout_sessions := public.workout_own_session(p_session);
  e jsonb := public.program_entry(s.program_version, s.day_name, p_exercise);
  w boolean := coalesce(p_warmup, false);
begin
  if e is null then raise exception '% is not on % in this session''s program', p_exercise, s.day_name; end if;
  if p_set is null or p_set < 1 or p_set > 20 then raise exception 'Set number must be 1-20'; end if;
  if w and p_set > 10 then raise exception 'At most 10 warmup sets'; end if;
  if p_weight is null or p_weight < 0 or p_weight > 2000 then raise exception 'Weight must be a number of lb'; end if;
  if p_reps is null or p_reps < 0 or p_reps > 100 then raise exception 'Reps must be a whole number 0-100'; end if;
  if not w and p_rir is null then raise exception 'RIR is required on working sets'; end if;
  if not w and p_rir is not null and (p_rir < 0 or p_rir > 5) then raise exception 'RIR must be 0-5'; end if;
  if not w and p_rest_min is not null and (p_rest_min < 0 or p_rest_min > 30) then raise exception 'Rest must be 0-30 minutes'; end if;

  insert into public.workout_sets (session_id, exercise, exercise_order, set_no, weight, reps, rir, unit,
                                   unilateral, note, is_warmup, rest_min)
  values (p_session, p_exercise, coalesce((e->>'order')::int, 1), p_set, p_weight, p_reps,
          case when w then null else p_rir end, 'lb',
          coalesce((e->>'unilateral')::boolean, false),
          case when w then null else nullif(trim(p_note), '') end, w,
          case when w then null else p_rest_min end)
  on conflict (session_id, exercise, is_warmup, set_no) do update set
    weight = excluded.weight, reps = excluded.reps, rir = excluded.rir, note = excluded.note,
    rest_min = excluded.rest_min, unilateral = excluded.unilateral;
  perform public.workout_touch(p_session);
end;
$$;

-- ---------------------------------------------------------------- 3. exercise notes
alter table public.exercise_catalog
  add column how_i_do_it text check (how_i_do_it is null or length(how_i_do_it) <= 4000),
  add column how_updated_at timestamptz;

create function public.exercise_save_notes(p_name text, p_text text, p_technique_change boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_text text := nullif(trim(coalesce(p_text, '')), '');
  v_old text;
  v_day date := public.local_today();
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if v_name = '' or length(v_name) > 120 then raise exception 'Pick an exercise'; end if;
  if length(coalesce(v_text, '')) > 4000 then raise exception 'Keep it under 4000 characters'; end if;
  select how_i_do_it into v_old from public.exercise_catalog where name = v_name;
  if v_old is not distinct from v_text and not coalesce(p_technique_change, false) then
    raise exception 'Nothing changed';
  end if;
  insert into public.exercise_catalog (name, how_i_do_it, how_updated_at)
  values (v_name, v_text, now())
  on conflict (name) do update set how_i_do_it = excluded.how_i_do_it, how_updated_at = excluded.how_updated_at;
  if coalesce(p_technique_change, false) then
    -- New baseline from the next exposure: today, or tomorrow when it was already trained today.
    if exists (select 1 from public.workout_sessions s join public.workout_sets ws on ws.session_id = s.session_id
                where s.day = v_day and ws.exercise = v_name) then
      v_day := v_day + 1;
    end if;
    insert into public.movement_events (day, day_name, exercise, kind, note)
    values (v_day, null, v_name, 'form_reset', 'Technique change (exercise notes)');
  end if;
end;
$$;
revoke execute on function public.exercise_save_notes(text, text, boolean) from public, anon;
grant execute on function public.exercise_save_notes(text, text, boolean) to authenticated;

-- ---------------------------------------------------------------- 4. coach reviews and coach flags
-- One row per detector flag the coach was shown in a run. Only disagreements wait for the owner
-- (status 'open'); a newer review of the same key supersedes an undecided older one.
create table public.coach_flag_reviews (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete cascade,
  through_date date not null,
  flag_key text not null,
  detector text not null,
  severity text not null check (severity in ('safety', 'high', 'medium', 'low')),
  verdict text not null check (verdict in ('agree', 'disagree', 'context')),
  reason text not null check (length(reason) between 3 and 600),
  flag jsonb not null,
  status text not null check (status in ('open', 'check', 'coach', 'superseded', 'closed')),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index coach_flag_reviews_key on public.coach_flag_reviews (flag_key, through_date desc);
create index coach_flag_reviews_open on public.coach_flag_reviews (status) where status = 'open';
alter table public.coach_flag_reviews enable row level security;
revoke all on public.coach_flag_reviews from anon, authenticated;
create policy owner_read on public.coach_flag_reviews for select to authenticated using ((select public.is_owner()));
create policy owner_update on public.coach_flag_reviews for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select on public.coach_flag_reviews to authenticated;
grant update (status, decided_at) on public.coach_flag_reviews to authenticated;

-- The coach's own flags. Never safety (safety is the detectors' job); every one points at real rows.
create table public.coach_notices (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete cascade,
  through_date date not null,
  title text not null check (length(title) between 3 and 200),
  area text not null,
  severity text not null check (severity in ('high', 'medium', 'low')),
  confidence text not null check (confidence in ('high', 'medium', 'low')),
  evidence text not null check (length(evidence) between 3 and 1500),
  refs jsonb not null,
  action text not null check (length(action) between 3 and 600),
  due text not null check (length(due) between 1 and 120),
  feedback text check (feedback in ('wrong')),
  feedback_at timestamptz,
  created_at timestamptz not null default now()
);
create index coach_notices_through on public.coach_notices (through_date desc);
alter table public.coach_notices enable row level security;
revoke all on public.coach_notices from anon, authenticated;
create policy owner_read on public.coach_notices for select to authenticated using ((select public.is_owner()));
create policy owner_update on public.coach_notices for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select on public.coach_notices to authenticated;
grant update (feedback, feedback_at) on public.coach_notices to authenticated;

-- Same as migration 17, plus reviews and notices, and up to 5 questions.
create or replace function public.submit_coach_analysis(p_through date, p_generated_at timestamptz, p_output jsonb, p_model text,
  p_philosophy_version text, p_proposals jsonb, p_coach jsonb)
returns uuid language plpgsql set search_path = '' as $$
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

  v_n := 0;
  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'questions', '[]'::jsonb)) loop
    v_n := v_n + 1;
    if v_n > 5 then
      raise exception 'at most 5 questions per run';
    end if;
    insert into public.coach_questions (analysis_id, asked_on, domain, question, why)
    values (v_id, p_through + 1, coalesce(nullif(v_c->>'domain', ''), 'general'), trim(v_c->>'question'), nullif(trim(coalesce(v_c->>'why', '')), ''))
    on conflict do nothing;
  end loop;

  -- Reviews of the detector flags (the API checked they cover exactly today's flags).
  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'reviews', '[]'::jsonb)) loop
    if coalesce(v_c->>'verdict', '') not in ('agree', 'disagree', 'context') then
      raise exception 'review: verdict must be agree, disagree or context';
    end if;
    update public.coach_flag_reviews set status = 'superseded'
     where flag_key = v_c->>'flag_key' and status = 'open';
    insert into public.coach_flag_reviews (analysis_id, through_date, flag_key, detector, severity, verdict, reason, flag, status)
    values (v_id, p_through, v_c->>'flag_key', coalesce(v_c->'flag'->>'detector', 'unknown'),
            coalesce(v_c->'flag'->>'severity', 'low'), v_c->>'verdict', trim(v_c->>'reason'), coalesce(v_c->'flag', '{}'::jsonb),
            case when v_c->>'verdict' = 'disagree' then 'open' else 'closed' end);
  end loop;

  v_n := 0;
  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'notices', '[]'::jsonb)) loop
    v_n := v_n + 1;
    if v_n > 3 then
      raise exception 'at most 3 coach flags per run';
    end if;
    insert into public.coach_notices (analysis_id, through_date, title, area, severity, confidence, evidence, refs, action, due)
    values (v_id, p_through, trim(v_c->>'title'), v_c->>'area', v_c->>'severity', v_c->>'confidence',
            trim(v_c->>'evidence'), v_c->'refs', trim(v_c->>'action'), trim(v_c->>'due'));
  end loop;

  return v_id;
end;
$$;
revoke execute on function public.submit_coach_analysis(date, timestamptz, jsonb, text, text, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------- per-exercise rest on the day page
-- Same as migration 11, plus the average measured rest (null when none was logged).
create or replace view public.exercise_session_summary with (security_invoker = true) as
select
  session_id, day, day_name, exercise,
  min(exercise_order) as exercise_order,
  count(*) as sets,
  max(weight) as top_weight,
  max(e1rm) as best_e1rm,
  sum(tonnage) as tonnage,
  round(avg(rir), 1) as avg_rir,
  round(avg(rest_min), 1) as avg_rest
from public.workout_set_metrics
where not is_warmup
group by session_id, day, day_name, exercise;
