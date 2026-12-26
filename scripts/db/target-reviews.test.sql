-- Targets nobody hits (ADR-050): the owner records Lower / Drop / Keep once per target; nobody else
-- reads or writes; nobody edits or deletes a decision.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.coach_target_reviews (target, value, choice, new_value, decided_on) values ('steps', '10000', 'lower', '6500', '2026-12-10');
insert into public.coach_target_reviews (target, value, choice, decided_on) values ('bedtime', '22:30', 'keep', '2026-12-10');
select t.assert((select count(*) = 2 from public.coach_target_reviews), 'the owner records and reads target decisions');
-- the owner can still lower the target itself (column grant on coach_goals)
update public.coach_goals set steps_target = 6500;
update public.coach_goals set steps_target = null;
reset role;
select t.raises($q$set local role authenticated; insert into public.coach_target_reviews (target, value, choice, decided_on) values ('steps', '10000', 'keep', '2026-12-10')$q$,
  'coach_target_reviews_pkey', 'one decision per target value');
select t.raises($q$set local role authenticated; insert into public.coach_target_reviews (target, value, choice, decided_on) values ('protein', '180', 'keep', '2026-12-10')$q$,
  'coach_target_reviews_target_check', 'only steps, sleep and bedtime');
select t.raises($q$set local role authenticated; insert into public.coach_target_reviews (target, value, choice, decided_on) values ('sleep', '8', 'maybe', '2026-12-10')$q$,
  'coach_target_reviews_choice_check', 'choice is lower, drop or keep');
select t.raises($q$set local role authenticated; update public.coach_target_reviews set choice = 'drop'$q$, 'permission denied', 'the owner cannot edit a decision');
select t.raises($q$set local role authenticated; delete from public.coach_target_reviews$q$, 'permission denied', 'the owner cannot delete a decision');

select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.coach_target_reviews), 'a non-owner sees no decisions');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.coach_target_reviews (target, value, choice, decided_on) values ('sleep', '8', 'keep', '2026-12-10')$q$,
  'row-level security', 'a non-owner cannot record one');
select t.raises($q$set local role anon; select * from public.coach_target_reviews$q$, 'permission denied', 'anon reads nothing');
rollback;
