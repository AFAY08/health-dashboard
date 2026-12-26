-- Log > Habits saves as the signed-in owner (role authenticated + RLS): a manual and an auto habit,
-- an override (0 = not done) and clearing it. The auto column takes only the four sources.
-- Habit tests (ADR-048): the owner sets what a habit improves, extends once to 21 days, settles a verdict.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.life_areas (name, kind, cadence) values ('Read 20 minutes', 'check', 'daily');
insert into public.life_areas (name, kind, cadence, auto) values ('Protein', 'check', 'daily', 'protein');
insert into public.area_checkins (area_id, day, value) select id, current_date, 0 from public.life_areas where name = 'Protein';
insert into public.area_checkins (area_id, day, value) select id, current_date, 1 from public.life_areas where name = 'Read 20 minutes';
update public.life_areas set active = false where name = 'Read 20 minutes';
delete from public.area_checkins where day = current_date and area_id = (select id from public.life_areas where name = 'Read 20 minutes');
select t.assert((select count(*) = 2 from public.life_areas where name in ('Read 20 minutes', 'Protein')), 'owner reads both habits');
select t.assert((select auto = 'protein' from public.life_areas where name = 'Protein'), 'owner saves an auto habit');
select t.assert((select value = 0 from public.area_checkins c join public.life_areas a on a.id = c.area_id where a.name = 'Protein'), 'an override of 0 (not done) is kept');
select t.assert((select auto is null from public.life_areas where name = 'Read 20 minutes'), 'a habit is manual unless asked');
insert into public.life_areas (name, kind, cadence, improves) values ('Lights out 23:00', 'check', 'daily', 'bedtime');
update public.life_areas set test_days = 21 where name = 'Lights out 23:00';
update public.life_areas set verdict = 'keep', verdict_on = current_date where name = 'Lights out 23:00';
update public.life_areas set name = 'Lights out 23:30', test_start = current_date, test_days = 14, verdict = null where name = 'Lights out 23:00';
select t.assert((select improves = 'bedtime' and test_days = 14 and test_start = current_date and verdict is null from public.life_areas where name = 'Lights out 23:30'), 'owner sets, extends, settles and restarts a habit test');
select t.assert((select test_days = 14 and improves is null and verdict is null from public.life_areas where name = 'Read 20 minutes'), 'a habit test defaults to 14 days, nothing named, no verdict');
reset role;
select t.raises($q$insert into public.life_areas (name, auto) values ('Bogus', 'water')$q$, 'life_areas_auto_check', 'only the four auto sources');
select t.raises($q$insert into public.life_areas (name, improves) values ('Bogus', 'mood')$q$, 'life_areas_improves_check', 'only the five things a habit can improve');
select t.raises($q$insert into public.life_areas (name, test_days) values ('Bogus', 28)$q$, 'life_areas_test_days_check', 'a test is 14 days, or 21 once extended');
select t.raises($q$insert into public.life_areas (name, verdict) values ('Bogus', 'extend')$q$, 'life_areas_verdict_check', 'a verdict is keep or drop');
rollback;
