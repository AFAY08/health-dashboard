-- What counts (migration 20261213000002, ADR-095): a PR is a set's weight x reps over the best set, a
-- weight step is still progress, and an order change (a program edit, a skipped lift, a logged
-- order_change) never restarts a baseline.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.seed_program();
-- Bench: 185 x 5/4 (best set 925), 165 x 9/8 (lighter, 1485 moved in a set: a PR), 190 x 4/4 (a weight
-- step: 760 in a set, still progress), 190 x 4/3 (neither).
select t.sheet(public.local_today() - 30, '[{"name":"Bench","sets":[[185,5,1,3],[185,4,1,3]]}]');
select t.sheet(public.local_today() - 26, '[{"name":"Bench","sets":[[165,9,1,3],[165,8,1,3]]}]');
select t.sheet(public.local_today() - 22, '[{"name":"Bench","sets":[[190,4,1,3],[190,4,1,3]]}]');
select t.sheet(public.local_today() - 18, '[{"name":"Bench","sets":[[190,4,1,3],[190,3,1,3]]}]');
select t.assert((select beats_best and best_top = 185 from public.v7_exposures(null)
                  where exercise = 'Bench' and day = public.local_today() - 26),
                'more weight x reps in a set at a lighter weight is a PR; the weight best stays 185');
select t.assert((select beats_best and best_top = 190 from public.v7_exposures(null)
                  where exercise = 'Bench' and day = public.local_today() - 22),
                'a weight step is still progress although its set moved less');
select t.assert((select not beats_best from public.v7_exposures(null)
                  where exercise = 'Bench' and day = public.local_today() - 18),
                'no step and no bigger set: no PR');

-- Squat done first, then Bench at slot 2 (the sheet sends the order done): no reset (was one before).
select t.sheet(public.local_today() - 14, '[{"name":"Barbell Squat","sets":[[225,5,1,3],[225,4,1,3]]},{"name":"Bench","sets":[[190,5,1,3],[190,4,1,3]]}]');
-- A logged order change restarts nothing either.
insert into public.movement_events (day, day_name, exercise, kind, note) values (public.local_today() - 12, 'Anterior', 'Bench', 'order_change', 'test');
select t.sheet(public.local_today() - 10, '[{"name":"Bench","sets":[[190,6,1,3],[190,5,1,3]]}]');
select t.assert((select string_agg(k_baseline::text, ',' order by day) from public.v7_exposures(null) where exercise = 'Bench') = '1,2,3,4,5,6',
                'Bench''s baseline runs through a slot change and an order_change event');
select t.assert((select ex_order from public.v7_exposures(null) where exercise = 'Bench' and day = public.local_today() - 14) = 2,
                'the exposure still records the slot it was done in');
rollback;
