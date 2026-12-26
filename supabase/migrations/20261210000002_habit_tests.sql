-- Habits as 14-day tests (the owner's brief, Part 4, 2026-12-10, ADR-048). Each habit names what it should
-- improve; its test runs 14 days from test_start (null = the day it was added), once extendable to 21; the
-- owner settles the day-14 verdict in the Today check-in. verdict keep = the habit stays (test over);
-- drop = archived; "make it smaller" restarts the test (new name, test_start, test_days 14, verdict null).
-- Additive: nothing running reads these yet. life_areas already grants insert/update on the whole table to
-- the owner role (20261127000014_coach.sql), so the new columns are covered; RLS is unchanged.
alter table public.life_areas
  add column if not exists improves text
    constraint life_areas_improves_check check (improves in ('sleep', 'bedtime', 'resting_hr', 'gym', 'just_do_it')),
  add column if not exists test_start date,
  add column if not exists test_days int not null default 14
    constraint life_areas_test_days_check check (test_days in (14, 21)),
  add column if not exists verdict text
    constraint life_areas_verdict_check check (verdict in ('keep', 'drop')),
  add column if not exists verdict_on date;
