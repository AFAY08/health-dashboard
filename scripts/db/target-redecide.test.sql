-- A re-offered target's new decision replaces the old one (ADR-055); only the owner; never past a Keep or a fresh decision.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
insert into public.coach_target_reviews (target, value, choice, new_value, decided_on) values
  ('steps', '10000', 'lower', '8000', current_date - 40),
  ('sleep', '8', 'keep', null, current_date - 40),
  ('bedtime', '23:00', 'lower', '23:30', current_date - 5);
select t.as_owner();
set local role authenticated;
select t.assert((select public.coach_target_redecide('steps', '10000', 'keep', null)), 'a re-offered decision is recorded');
select t.assert((select choice = 'keep' and decided_on >= current_date - 1 from public.coach_target_reviews where target = 'steps'), 'it replaces the old one, dated today');
select t.assert((select not public.coach_target_redecide('sleep', '8', 'lower', '7')), 'a Keep is final');
select t.assert((select not public.coach_target_redecide('bedtime', '23:00', 'keep', null)), 'a decision under 28 days old stands');
select t.raises($q$set local role authenticated; update public.coach_target_reviews set choice = 'drop'$q$, 'permission denied', 'direct edits are still refused');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; select public.coach_target_redecide('steps', '10000', 'drop', null)$q$,
  'not authorized', 'a non-owner cannot');
select t.raises($q$set local role anon; select public.coach_target_redecide('steps', '10000', 'drop', null)$q$, 'permission denied', 'anon cannot');
rollback;
