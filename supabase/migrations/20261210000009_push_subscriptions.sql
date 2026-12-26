-- Refine 2 Part 2 (ADR-058): the one opt-in notification. A phone's Web Push subscription (endpoint and keys,
-- never anything about the owner) and the evening it last got the bedtime push, so it is sent at most once a
-- night. The owner reads, adds and deletes their own; the schedule (admin key) marks last_sent_on. Additive.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique check (endpoint like 'https://%'),
  p256dh text not null,
  auth text not null,
  last_sent_on date,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, delete on public.push_subscriptions to authenticated;
grant update (p256dh, auth) on public.push_subscriptions to authenticated;
drop policy if exists owner_read on public.push_subscriptions;
create policy owner_read on public.push_subscriptions for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.push_subscriptions;
create policy owner_insert on public.push_subscriptions for insert to authenticated with check ((select public.is_owner()));
drop policy if exists owner_update on public.push_subscriptions;
create policy owner_update on public.push_subscriptions for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
drop policy if exists owner_delete on public.push_subscriptions;
create policy owner_delete on public.push_subscriptions for delete to authenticated using ((select public.is_owner()));
