-- Detector layer (COACH_ENGINE.md): day one, the flag log that drives dedupe/escalation, and
-- proposed/applied changes with their later evaluation (closing the loop).

-- ---------------------------------------------------------------- day one
-- Tracking started on day one. Earlier data never counts toward performance, adherence or
-- pattern trends; vitals and bodyweight may use it only as a low-confidence baseline (TS engine).
insert into public.app_config (key, value) values ('day_one', (now() at time zone 'America/New_York')::date::text)
on conflict (key) do update set value = excluded.value;

create or replace function public.day_one()
returns date language sql stable set search_path = '' as $$
  select coalesce((select value from public.app_config where key = 'day_one')::date, '1900-01-01'::date);
$$;

-- Every v7 computation (exposures, bests, stalls, volume) already skips sets this function
-- excludes, so sets logged before day one drop out of all training trends in one place.
create or replace function public.flag_excludes_set(p_session uuid, p_exercise text, p_set int, p_warmup boolean)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.workout_sessions s where s.session_id = p_session and s.day < public.day_one())
  or exists (
    select 1 from public.data_flags f
     where f.cleared_at is null and f.effect = 'exclude' and f.session_id = p_session
       and (f.scope = 'session'
            or (f.scope = 'exercise' and f.exercise = p_exercise)
            or (f.scope = 'set' and f.exercise = p_exercise and f.set_no = p_set and coalesce(f.is_warmup, false) = p_warmup)));
$$;
revoke execute on function public.day_one() from anon;

-- ---------------------------------------------------------------- flag log
-- One row per detector flag per run (written by the analysis submit). `shown` = it made the
-- run's top list (or is safety). Dedupe: a shown key isn't shown again for 7 days unless its
-- magnitude got worse; a key shown twice and still firing escalates one severity level.
create table public.coach_flag_log (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete cascade,
  through_date date not null,
  key text not null,
  detector text not null,
  area text not null,
  severity text not null check (severity in ('safety', 'high', 'medium', 'low')),
  confidence text not null check (confidence in ('high', 'medium', 'low')),
  magnitude numeric,
  shown boolean not null,
  escalated boolean not null default false,
  flag jsonb not null,
  created_at timestamptz not null default now()
);
create index coach_flag_log_key on public.coach_flag_log (key, through_date desc);
alter table public.coach_flag_log enable row level security;
revoke all on public.coach_flag_log from anon, authenticated;
create policy owner_read on public.coach_flag_log for select to authenticated using ((select public.is_owner()));
grant select on public.coach_flag_log to authenticated;

-- ---------------------------------------------------------------- changes (proposed / applied)
-- Big changes (add/swap/remove an exercise, sets, split, deload) are `proposed` and the lifter
-- accepts or rejects them in the Today check-in. Small ones (load/rep progression) are recorded
-- as `auto_applied`. Accepted and auto-applied changes are evaluated 14-28 days later against
-- the metric they should move; the result feeds Coach Memory and future proposal ranking.
create table public.coach_changes (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete set null,
  key text not null,
  kind text not null,
  size text not null check (size in ('small', 'big')),
  title text not null check (length(title) between 3 and 300),
  detail text check (detail is null or length(detail) <= 2000),
  metric text,                     -- what it should move, e.g. 'e1rm:Bench', 'volume:triceps', 'sleep_total_hr'
  direction text check (direction in ('up', 'down')),
  baseline numeric,                -- the metric when it was applied
  status text not null default 'proposed'
    check (status in ('proposed', 'accepted', 'rejected', 'auto_applied', 'expired')),
  created_on date not null,
  decided_at timestamptz,
  applied_on date,                 -- accepted or auto-applied date (evaluation clock starts here)
  evaluation jsonb,                -- {result: worked|no_change|worse|insufficient, before, after, n, note}
  evaluated_on date,
  created_at timestamptz not null default now()
);
create unique index coach_changes_open_key on public.coach_changes (key) where status = 'proposed';
alter table public.coach_changes enable row level security;
revoke all on public.coach_changes from anon, authenticated;
create policy owner_read on public.coach_changes for select to authenticated using ((select public.is_owner()));
create policy owner_update on public.coach_changes for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select on public.coach_changes to authenticated;
grant update (status, decided_at, applied_on) on public.coach_changes to authenticated;

