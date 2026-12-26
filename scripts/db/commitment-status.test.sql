-- Commitment status from the check-in (setCommitmentStatus): the owner can set done, skipped, missed and reopen;
-- 'dropped' stays the coach's; a non-owner changes nothing.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
insert into public.coach_commitments (id, created_on, domain, text, target, check_on)
  values ('00000000-0000-0000-0000-00000000c001', '2030-01-01', 'training', 'Beat 185 x 7/4 on Bench', 'more reps', '2030-01-02');
select t.as_owner();
set local role authenticated;
-- The exact update the action sends.
update public.coach_commitments set status = 'missed', status_source = 'lifter', status_at = now() where id = '00000000-0000-0000-0000-00000000c001';
select t.assert((select status = 'missed' from public.coach_commitments where id = '00000000-0000-0000-0000-00000000c001'), 'the owner marks a commitment Missed');
update public.coach_commitments set status = 'done', status_source = 'lifter', status_at = now() where id = '00000000-0000-0000-0000-00000000c001';
update public.coach_commitments set status = 'skipped', status_source = 'lifter', status_at = now() where id = '00000000-0000-0000-0000-00000000c001';
update public.coach_commitments set status = 'open', status_source = null, status_at = null where id = '00000000-0000-0000-0000-00000000c001';
select t.assert((select status = 'open' from public.coach_commitments where id = '00000000-0000-0000-0000-00000000c001'), 'done, skipped and reopen still work');
-- Done against the data, with its one-line reason (ADR-073); reopening clears it.
update public.coach_commitments set status = 'done', status_source = 'lifter', status_at = now(), lifter_reason = 'Logged 185 x 7/4 on a different bench' where id = '00000000-0000-0000-0000-00000000c001';
select t.assert((select lifter_reason = 'Logged 185 x 7/4 on a different bench' from public.coach_commitments where id = '00000000-0000-0000-0000-00000000c001'), 'the owner saves a reason with Done');
select t.raises($q$update public.coach_commitments set lifter_reason = repeat('x', 161) where id = '00000000-0000-0000-0000-00000000c001'$q$,
  'check constraint', 'a reason is one line: at most 160 characters');
update public.coach_commitments set status = 'open', status_source = null, status_at = null, lifter_reason = null where id = '00000000-0000-0000-0000-00000000c001';
select t.raises($q$update public.coach_commitments set status = 'dropped' where id = '00000000-0000-0000-0000-00000000c001'$q$,
  'row-level security', 'dropped stays the coach''s');
reset role;
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
update public.coach_commitments set status = 'missed' where id = '00000000-0000-0000-0000-00000000c001';
reset role;
select t.assert((select status = 'open' from public.coach_commitments where id = '00000000-0000-0000-0000-00000000c001'), 'a non-owner changes nothing');
rollback;
