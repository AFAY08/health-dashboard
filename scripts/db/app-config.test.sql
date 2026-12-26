-- The signed-in owner can run the training functions (they read app_config.timezone / day_one as the
-- caller) and still can't read owner_email. Catches a new function that needs another app_config key.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
select t.assert(public.day_one() is not null, 'owner can call day_one()');
select t.assert((select count(*) from public.v7_program_as_of(null)) >= 0, 'owner can call v7_program_as_of');
select t.assert((select count(*) from public.v7_movement_status(null)) >= 0, 'owner can call v7_movement_status');
select t.assert((select count(*) from public.v7_stall_cards(null)) >= 0, 'owner can call v7_stall_cards');
select t.assert((select count(*) from public.v7_coverage(null)) >= 0, 'owner can call v7_coverage');
select t.assert((select count(*) from public.v7_muscles(null)) >= 0, 'owner can call v7_muscles');
select t.assert(public.v7_global(null) is not null, 'owner can call v7_global');
select t.assert(not exists (select 1 from public.app_config where key = 'owner_email'), 'owner_email is not readable by the signed-in role');
rollback;
