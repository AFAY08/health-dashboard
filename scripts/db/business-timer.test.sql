-- The business hours timer (ADR-066): one open run at most, owner only, removed with its business.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.businesses (name, kind) values ('Timer test', 'tiktok_affiliate') returning id as bid \gset
insert into public.business_timer_runs (business_id, started_at) values (:'bid', now() - interval '90 minutes');
select t.assert((select count(*) = 1 from public.business_timer_runs where stopped_at is null), 'the owner starts a run');
reset role;
select t.raises(format($q$set local role authenticated; insert into public.business_timer_runs (business_id) values (%L)$q$, :'bid'), 'duplicate key', 'only one run is open at a time');
set local role authenticated;
update public.business_timer_runs set stopped_at = now() where stopped_at is null;
select t.assert((select round(extract(epoch from stopped_at - started_at) / 60) = 90 from public.business_timer_runs), 'the owner stops it');
insert into public.business_timer_runs (business_id) values (:'bid');
delete from public.business_timer_runs where stopped_at is null;
select t.assert((select count(*) = 1 from public.business_timer_runs), 'the owner deletes a run');
reset role;
select t.raises(format($q$set local role authenticated; update public.business_timer_runs set stopped_at = started_at - interval '1 minute' where business_id = %L$q$, :'bid'), 'check constraint', 'a run cannot stop before it starts');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.business_timer_runs), 'a non-owner sees none');
reset role;
select t.raises(format($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.business_timer_runs (business_id) values (%L)$q$, :'bid'),
  'row-level security', 'a non-owner cannot start one');
select t.as_owner();
delete from public.businesses where id = :'bid';
select t.assert((select count(*) = 0 from public.business_timer_runs), 'deleting the business removes its runs');
rollback;
