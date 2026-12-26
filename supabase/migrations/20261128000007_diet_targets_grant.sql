-- coach_goals is updated through column-level grants (migration 14); the diet plan columns from
-- 20261128000006 were missing from it, so saving Settings > Goals failed with "permission denied".
grant update (kcal_target, protein_target_g, carbs_target_g, fat_target_g, water_min_oz, water_max_oz)
  on public.coach_goals to authenticated;
