-- Body measures (ADR-060): the owner logs a Sunday waist, changes it, or skips the week; nobody else reads or writes.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.body_measures (week_of, waist_in) values ('2026-12-13', 32.5)
  on conflict (week_of) do update set waist_in = excluded.waist_in;
insert into public.body_measures (week_of, waist_in) values ('2026-12-13', 32.25)
  on conflict (week_of) do update set waist_in = excluded.waist_in;
insert into public.body_measures (week_of, waist_in) values ('2026-12-20', null);
select t.assert((select count(*) = 2 and max(waist_in) = 32.25 from public.body_measures), 'the owner logs, changes and skips a week');
reset role;
select t.raises($q$set local role authenticated; insert into public.body_measures (week_of, waist_in) values ('2026-12-14', 32)$q$, 'body_measures_week_of_check', 'weeks start on Sunday');
select t.raises($q$set local role authenticated; insert into public.body_measures (week_of, waist_in) values ('2026-12-27', 3.2)$q$, 'body_measures_waist_in_check', 'inches, 15-80');
select t.raises($q$set local role authenticated; delete from public.body_measures$q$, 'permission denied', 'the owner cannot delete');
select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.body_measures), 'a non-owner sees none');
reset role;
select t.raises($q$select set_config('request.jwt.claims', '{"email":"stranger@test"}', true); set local role authenticated; insert into public.body_measures (week_of, waist_in) values ('2027-01-03', 33)$q$,
  'row-level security', 'a non-owner cannot log one');
rollback;
