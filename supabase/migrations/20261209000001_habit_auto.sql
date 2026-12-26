-- Habits that tick themselves (Log > Habits, 2026-12-09, ADR-040): a daily habit may follow a value the
-- app already has: protein >= the diet plan's protein, sleep >= the sleep target, a workout logged that
-- day, steps >= the steps target. null = ticked by hand (every existing row). An area_checkins row for
-- the day still wins (the owner's override: 1 = done, 0 = not done). Additive: nothing running reads it yet;
-- life_areas already grants insert/update on the whole table to the owner role, so the column is covered.
alter table public.life_areas add column if not exists auto text
  constraint life_areas_auto_check check (auto in ('protein', 'sleep', 'trained', 'steps'));
