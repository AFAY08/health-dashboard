-- Calendar feed keys (ADR-061): the owner makes and revokes keys and never reads a hash back; nobody else sees any.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.calendar_keys (key_hash, label) values (repeat('a', 64), 'iPhone');
select t.assert((select count(*) = 1 and bool_and(revoked_at is null) from public.calendar_keys), 'the owner makes a key and lists it');
update public.calendar_keys set revoked_at = now();
select t.assert((select bool_and(revoked_at is not null) from public.calendar_keys), 'the owner revokes it');
reset role;
select t.raises($q$set local role authenticated; select key_hash from public.calendar_keys$q$, 'permission denied', 'the owner never reads a hash back');
select t.raises($q$set local role authenticated; update public.calendar_keys set key_hash = repeat('b', 64)$q$, 'permission denied', 'a hash cannot be changed');
select t.raises($q$set local role authenticated; delete from public.calendar_keys$q$, 'permission denied', 'keys are revoked, not deleted');
select t.raises($q$set local role authenticated; insert into public.calendar_keys (key_hash) values ('nothex')$q$, 'calendar_keys_key_hash_check', 'only a SHA-256 hash');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.calendar_keys), 'a non-owner sees none');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.calendar_keys (key_hash) values (repeat('c', 64))$q$,
  'row-level security', 'a non-owner cannot make one');
rollback;
