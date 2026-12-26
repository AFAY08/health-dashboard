-- Refine 2 Part 5 (ADR-061): the private calendar feed's keys. Like vault_keys: only a SHA-256 hash is stored,
-- the URL is shown once, and the owner revokes it in Settings. A key reads the .ics feed and nothing else. Additive.
create table if not exists public.calendar_keys (
  id uuid primary key default gen_random_uuid(),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  label text not null default 'iPhone' check (length(label) between 1 and 60),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

alter table public.calendar_keys enable row level security;
revoke all on public.calendar_keys from anon, authenticated;
drop policy if exists owner_read on public.calendar_keys;
create policy owner_read on public.calendar_keys for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.calendar_keys;
create policy owner_insert on public.calendar_keys for insert to authenticated with check ((select public.is_owner()));
drop policy if exists owner_update on public.calendar_keys;
create policy owner_update on public.calendar_keys for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select (id, label, created_at, last_used_at, revoked_at) on public.calendar_keys to authenticated;
grant insert (key_hash, label) on public.calendar_keys to authenticated;
grant update (revoked_at) on public.calendar_keys to authenticated;
