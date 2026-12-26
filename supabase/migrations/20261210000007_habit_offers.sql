-- Refine brief Part 4 (ADR-055): habit tests offered in Today's check-in when none is running. This table
-- remembers "Not now" (hidden for 7 days). The owner reads, inserts and updates; nobody deletes. Additive.
create table if not exists public.coach_habit_offers (
  key text primary key check (key in ('bedtime', 'sleep', 'protein')),
  snoozed_until date not null,
  created_at timestamptz not null default now()
);
alter table public.coach_habit_offers enable row level security;
revoke all on public.coach_habit_offers from anon, authenticated;
grant select, insert, update on public.coach_habit_offers to authenticated;
drop policy if exists owner_read on public.coach_habit_offers;
create policy owner_read on public.coach_habit_offers for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.coach_habit_offers;
create policy owner_insert on public.coach_habit_offers for insert to authenticated with check ((select public.is_owner()));
drop policy if exists owner_update on public.coach_habit_offers;
create policy owner_update on public.coach_habit_offers for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
