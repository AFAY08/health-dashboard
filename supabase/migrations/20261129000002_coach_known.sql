-- The coach is for what the lifter doesn't already know (ADR-019).
-- 1. "Knew this" on a detector flag: held back until it gets 25%+ worse, there's a new occurrence
--    (safety), or 28 days pass (rank.ts). One row per flag key; re-marking replaces it.
-- 2. "Knew this" on a coach notice (feedback = 'known'), next to the existing 'wrong'.
create table public.coach_flag_known (
  flag_key text primary key check (length(flag_key) between 1 and 200),
  title text not null check (length(title) between 1 and 300),
  detector text not null check (length(detector) between 1 and 60),
  magnitude numeric,
  evidence_to date,
  marked_at timestamptz not null default now()
);
alter table public.coach_flag_known enable row level security;
revoke all on public.coach_flag_known from anon, authenticated;
create policy owner_all on public.coach_flag_known for all to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select, insert, update, delete on public.coach_flag_known to authenticated;

alter table public.coach_notices drop constraint if exists coach_notices_feedback_check;
alter table public.coach_notices add constraint coach_notices_feedback_check check (feedback in ('wrong', 'known'));
