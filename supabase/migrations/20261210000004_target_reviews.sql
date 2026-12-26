-- Part 6 of the owner's 2026-12-10 brief (ADR-050): a target hit on under 20% of the last 28 days is
-- offered once in Today's check-in as Lower / Drop / Keep. This table remembers the answer so the
-- offer never repeats. The owner reads and inserts; nobody edits or deletes. Additive.
create table if not exists public.coach_target_reviews (
  target text not null check (target in ('steps', 'sleep', 'bedtime')),
  value text not null check (length(value) between 1 and 20),   -- the target as it stood when decided
  choice text not null check (choice in ('lower', 'drop', 'keep')),
  new_value text check (new_value is null or length(new_value) between 1 and 20),
  decided_on date not null,
  created_at timestamptz not null default now(),
  primary key (target, value)
);
alter table public.coach_target_reviews enable row level security;
revoke all on public.coach_target_reviews from anon, authenticated;
grant select, insert on public.coach_target_reviews to authenticated;
drop policy if exists owner_read on public.coach_target_reviews;
create policy owner_read on public.coach_target_reviews for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.coach_target_reviews;
create policy owner_insert on public.coach_target_reviews for insert to authenticated with check ((select public.is_owner()));
