-- Refine 2 Part 4 (ADR-060): the weekly waist, asked in Sunday's check-in. One row per week (week_of = that
-- week's Sunday); waist_in null = "Not this week". The owner reads, adds and changes their own. Additive.
create table if not exists public.body_measures (
  week_of date primary key check (extract(dow from week_of) = 0),
  waist_in numeric check (waist_in is null or (waist_in >= 15 and waist_in <= 80)),
  created_at timestamptz not null default now()
);
alter table public.body_measures enable row level security;
revoke all on public.body_measures from anon, authenticated;
grant select, insert, update on public.body_measures to authenticated;
drop policy if exists owner_read on public.body_measures;
create policy owner_read on public.body_measures for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.body_measures;
create policy owner_insert on public.body_measures for insert to authenticated with check ((select public.is_owner()));
drop policy if exists owner_update on public.body_measures;
create policy owner_update on public.body_measures for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
