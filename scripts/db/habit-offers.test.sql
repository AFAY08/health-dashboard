-- Habit offers (ADR-055): the owner hides an offer for 7 days ("Not now") and can hide it again; nobody else reads or writes.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.coach_habit_offers (key, snoozed_until) values ('bedtime', '2026-12-17')
  on conflict (key) do update set snoozed_until = excluded.snoozed_until;
insert into public.coach_habit_offers (key, snoozed_until) values ('bedtime', '2026-12-24')
  on conflict (key) do update set snoozed_until = excluded.snoozed_until;
select t.assert((select snoozed_until = '2026-12-24' from public.coach_habit_offers where key = 'bedtime'), 'the owner hides an offer and hides it again');
reset role;
select t.raises($q$set local role authenticated; insert into public.coach_habit_offers (key, snoozed_until) values ('finance', '2026-12-17')$q$,
  'coach_habit_offers_key_check', 'only bedtime, sleep and protein (never money)');
select t.raises($q$set local role authenticated; delete from public.coach_habit_offers$q$, 'permission denied', 'the owner cannot delete');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.coach_habit_offers), 'a non-owner sees none');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.coach_habit_offers (key, snoozed_until) values ('sleep', '2026-12-17')$q$,
  'row-level security', 'a non-owner cannot hide one');
rollback;
