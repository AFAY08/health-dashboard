-- Push subscriptions (ADR-058): the owner adds, re-adds and removes their phone; nobody else sees or adds one;
-- the owner can't fake "sent tonight" (last_sent_on is the schedule's, admin key).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
-- The exact statements savePushSubscription sends: an insert, and on a repeat (23505) an update of the keys only.
insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/abc', 'k1', 'a1');
select t.raises($q$insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/abc', 'k2', 'a2')$q$,
  'duplicate key', 'a repeat insert is a unique violation (the action then updates the keys)');
update public.push_subscriptions set p256dh = 'k2', auth = 'a2' where endpoint = 'https://push.example/abc';
-- What PostgREST's upsert sends (it sets every column, endpoint included): denied, which is why nothing was ever
-- stored before 2026-12-11 (Mistakes to Avoid row 26). The action must never go back to .upsert().
select t.raises($q$insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/abc', 'k3', 'a3')
  on conflict (endpoint) do update set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth$q$,
  'permission denied', 'a PostgREST-style upsert is refused for the owner');
select t.assert((select count(*) = 1 and min(p256dh) = 'k2' from public.push_subscriptions), 'the owner subscribes and re-subscribes one phone');
reset role;
select t.raises($q$set local role authenticated; update public.push_subscriptions set last_sent_on = '2026-12-10'$q$, 'permission denied', 'the owner cannot mark a push sent');
select t.raises($q$set local role authenticated; insert into public.push_subscriptions (endpoint, p256dh, auth) values ('http://x', 'k', 'a')$q$,
  'push_subscriptions_endpoint_check', 'https endpoints only');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.push_subscriptions), 'a non-owner sees none');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/zzz', 'k', 'a')$q$,
  'row-level security', 'a non-owner cannot subscribe');
select t.as_owner();
set local role authenticated;
delete from public.push_subscriptions where endpoint = 'https://push.example/abc';
select t.assert((select count(*) = 0 from public.push_subscriptions), 'the owner unsubscribes');
reset role;
rollback;
