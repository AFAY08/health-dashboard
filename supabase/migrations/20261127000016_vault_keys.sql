-- Read-only keys for the Obsidian vault sync on the lifter's computer.
-- Only a SHA-256 hash is stored; the key itself is shown once in the dashboard.
-- A vault key can read GET /api/analysis/vault and nothing else.
create table public.vault_keys (
  id uuid primary key default gen_random_uuid(),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  label text not null default 'Desktop' check (length(label) between 1 and 60),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

alter table public.vault_keys enable row level security;
revoke all on public.vault_keys from anon, authenticated;
create policy owner_read on public.vault_keys for select to authenticated using ((select public.is_owner()));
create policy owner_insert on public.vault_keys for insert to authenticated with check ((select public.is_owner()));
create policy owner_update on public.vault_keys for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select (id, label, created_at, last_used_at, revoked_at) on public.vault_keys to authenticated;
grant insert (key_hash, label) on public.vault_keys to authenticated;
grant update (revoked_at) on public.vault_keys to authenticated;
