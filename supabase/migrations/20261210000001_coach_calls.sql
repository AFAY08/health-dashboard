-- Part 2 of the owner's 2026-12-10 brief (ADR-046): "the call" on Today is stored every coached day
-- and scored automatically by the same evaluator as coach_changes (evaluate.ts). Written only by the
-- analysis submit (service role); the owner reads. Additive.
create table if not exists public.coach_calls (
  id uuid primary key default gen_random_uuid(),
  day date not null unique,          -- the day the call is for (the run's "today")
  kind text not null,                -- safety | flag | run_plan
  key text not null,
  action text not null check (length(action) between 3 and 300),
  number text check (number is null or length(number) <= 300),
  metric text,                       -- what it should move (same keys as coach_changes.metric)
  direction text check (direction in ('up', 'down')),
  baseline numeric,
  check_on date not null,            -- the date we'll know
  result text check (result in ('worked', 'didnt', 'too_early', 'unscored')),
  before numeric,
  after numeric,
  note text check (note is null or length(note) <= 500),
  evaluated_on date,
  created_at timestamptz not null default now()
);
alter table public.coach_calls enable row level security;
revoke all on public.coach_calls from anon, authenticated;
drop policy if exists owner_read on public.coach_calls;
create policy owner_read on public.coach_calls for select to authenticated using ((select public.is_owner()));
grant select on public.coach_calls to authenticated;
