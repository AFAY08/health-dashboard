-- Refine 2, Part 9 (ADR-066): the business hours timer. Start / Stop on Data → Business (computer only) records
-- a run here; the week's runs pre-fill the Sunday chat's hours question (the copied prompt carries the total),
-- and the owner's answer in that chat is what gets saved (a manual edit wins). Runs never count as hours on
-- their own, so nothing is counted twice. At most one run is open. Additive.
create table if not exists public.business_timer_runs (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  started_at timestamptz not null default now(),
  stopped_at timestamptz,
  created_at timestamptz not null default now(),
  check (stopped_at is null or stopped_at > started_at)
);
create unique index if not exists business_timer_runs_one_open on public.business_timer_runs ((true)) where stopped_at is null;
alter table public.business_timer_runs enable row level security;
revoke all on public.business_timer_runs from anon, authenticated;
grant select, insert, update, delete on public.business_timer_runs to authenticated;
drop policy if exists owner_read on public.business_timer_runs;
create policy owner_read on public.business_timer_runs for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.business_timer_runs;
create policy owner_insert on public.business_timer_runs for insert to authenticated with check ((select public.is_owner()));
drop policy if exists owner_update on public.business_timer_runs;
create policy owner_update on public.business_timer_runs for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
drop policy if exists owner_delete on public.business_timer_runs;
create policy owner_delete on public.business_timer_runs for delete to authenticated using ((select public.is_owner()));
