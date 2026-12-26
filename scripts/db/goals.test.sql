-- Settings > Goals saves as the signed-in owner (role authenticated, column grants + RLS).
-- Catches a new coach_goals column that the owner isn't granted (20261128000007).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
update public.coach_goals set goal = 'lean_bulk', focus = 'x', weekly_gain_lb = 0.2, weekly_rate_pct = 0.1, sleep_target_hr = 8,
  bedtime_target = '23:00', steps_target = 9000, kcal_target = 2900, protein_target_g = 180, carbs_target_g = 350,
  fat_target_g = 80, water_min_oz = 60, water_max_oz = 120, updated_at = now()
where id = 1;
reset role;
select t.assert((select kcal_target = 2900 and protein_target_g = 180 and water_min_oz = 60 and water_max_oz = 120 from public.coach_goals where id = 1), 'owner saves every Goals field, diet plan included');
select t.raises($q$update public.coach_goals set water_min_oz = 130, water_max_oz = 120 where id = 1$q$, 'coach_goals_water_range', 'water range low <= high');
rollback;
