-- The owner can mark a commitment Missed (fix night, 2026-12-11). The Today check-in's Missed button (and Override
-- of a data-scored one) sends status 'missed', but the 2026-11-27 policy only let the owner set open, done or
-- skipped, so every Missed tap failed with "new row violates row-level security policy". Additive: a second
-- permissive update policy (policies OR together) that allows 'missed'; the old policy is untouched. 'dropped'
-- stays the coach's (admin key).
create policy owner_update_missed on public.coach_commitments for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()) and status = 'missed');
