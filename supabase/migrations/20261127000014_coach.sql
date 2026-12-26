-- AI coach: goals, commitments (accountability), memory, weekly reviews, life areas.
-- The coach is the 5:45 AM scheduled task. Numbers it reasons over are computed in
-- src/lib/coach (pure TS, tested) and served through /api/analysis/input.

-- ---------------------------------------------------------------- goals
create table public.coach_goals (
  id int primary key default 1 check (id = 1),
  goal text not null default 'lean_bulk' check (goal in ('lean_bulk', 'cut', 'recomp', 'maintain', 'strength')),
  focus text not null default 'Get bigger and stronger',
  weekly_gain_lb numeric check (weekly_gain_lb between -3 and 3),        -- set by the diet app; edited here when it changes
  weekly_rate_pct numeric check (weekly_rate_pct between -2 and 2),
  sleep_target_hr numeric check (sleep_target_hr between 4 and 12),
  bedtime_target time,
  steps_target int check (steps_target between 0 and 50000),
  diet_app_note text not null default 'Calories and macros are set by the diet app; the coach never overrides them.',
  updated_at timestamptz not null default now()
);
insert into public.coach_goals (goal, weekly_gain_lb, weekly_rate_pct, sleep_target_hr, bedtime_target)
values ('lean_bulk', 0.2, 0.1, 8, '23:00');

create table public.lift_goals (
  exercise text primary key,
  target_weight numeric not null check (target_weight > 0),
  target_reps int not null default 1 check (target_reps between 1 and 30),
  by_date date,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- life areas (expandable domains)
create table public.life_areas (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) between 1 and 60),
  description text not null default '',
  kind text not null default 'check' check (kind in ('check', 'number')),   -- check = did it / didn't; number = a value
  unit text,
  target numeric,
  cadence text not null default 'daily' check (cadence in ('daily', 'weekly')),
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table public.area_checkins (
  area_id uuid not null references public.life_areas (id) on delete cascade,
  day date not null,
  value numeric not null,
  note text,
  updated_at timestamptz not null default now(),
  primary key (area_id, day)
);

-- ---------------------------------------------------------------- coach output
create table public.coach_commitments (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete set null,
  created_on date not null,
  domain text not null check (domain in ('training', 'recovery', 'sleep', 'nutrition', 'activity', 'body', 'life', 'other')),
  area_id uuid references public.life_areas (id) on delete set null,
  text text not null check (length(trim(text)) > 0),
  target text not null check (length(trim(target)) > 0),         -- measurable: "sleep >= 8h on 4 of the next 5 nights"
  check_on date not null,
  status text not null default 'open' check (status in ('open', 'done', 'skipped', 'missed', 'dropped')),
  status_source text check (status_source in ('lifter', 'coach')),
  status_at timestamptz,
  outcome text,
  created_at timestamptz not null default now()
);
create index coach_commitments_status on public.coach_commitments (status, check_on);

create table public.coach_memory (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete set null,
  content text not null check (length(content) between 1 and 40000),
  created_at timestamptz not null default now()
);

create table public.coach_reviews (
  week_start date primary key,                                     -- Monday
  analysis_id uuid references public.analyses (id) on delete set null,
  content text not null check (length(content) between 1 and 40000),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- submit (one transaction)
-- p_coach: { memory_md?, weekly_review_md?, commitments?: [{domain, text, target, check_on, area_id?}],
--            commitment_updates?: [{id, status, outcome?}] }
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

  return v_id;
end;
$$;

revoke execute on function public.submit_coach_analysis(date, timestamptz, jsonb, text, text, jsonb, jsonb)
  from public, anon, authenticated;

-- ---------------------------------------------------------------- security
do $$
declare t text;
begin
  foreach t in array array['coach_goals', 'lift_goals', 'life_areas', 'area_checkins', 'coach_commitments',
                           'coach_memory', 'coach_reviews']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
  -- edited by the lifter from the dashboard
  foreach t in array array['lift_goals', 'life_areas', 'area_checkins']
  loop
    execute format('grant insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check ((select public.is_owner()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;

-- goals: update only (one row)
grant update (goal, focus, weekly_gain_lb, weekly_rate_pct, sleep_target_hr, bedtime_target, steps_target, updated_at)
  on public.coach_goals to authenticated;
create policy owner_update on public.coach_goals for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));

-- commitments: the lifter can only mark status (done / skipped / reopen)
grant update (status, status_source, status_at) on public.coach_commitments to authenticated;
create policy owner_update on public.coach_commitments for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()) and status in ('open', 'done', 'skipped'));
