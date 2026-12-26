-- A commitment marked Done against the data carries a one-line reason (coach round, 2026-12-11; ADR-073).
-- Additive: a nullable column, at most 160 characters, that the owner may write with the status.
alter table public.coach_commitments add column if not exists lifter_reason text
  check (lifter_reason is null or char_length(lifter_reason) between 1 and 160);
grant update (lifter_reason) on public.coach_commitments to authenticated;
