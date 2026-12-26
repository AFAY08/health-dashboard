-- The diet app's plan, typed in Settings > Goals: calories, protein, carbs, fat (per day) and a
-- water range in oz. The app sets them; the coach reads them and never overrides them.
alter table public.coach_goals
  add column kcal_target int check (kcal_target between 800 and 8000),
  add column protein_target_g int check (protein_target_g between 0 and 600),
  add column carbs_target_g int check (carbs_target_g between 0 and 1500),
  add column fat_target_g int check (fat_target_g between 0 and 500),
  add column water_min_oz int check (water_min_oz between 0 and 400),
  add column water_max_oz int check (water_max_oz between 0 and 400),
  add constraint coach_goals_water_range check (water_min_oz is null or water_max_oz is null or water_min_oz <= water_max_oz);
