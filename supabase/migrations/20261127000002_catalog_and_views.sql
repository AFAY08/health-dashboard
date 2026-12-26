-- Metric catalog seed (from Health Auto Export files seen 2026-11-27) and read views.

insert into public.metric_catalog
  (metric, display_name, category, expected_unit, min_value, max_value, key_metric) values
  -- nutrition
  ('dietary_energy', 'Calories', 'nutrition', 'kcal', 0, 15000, true),
  ('protein', 'Protein', 'nutrition', 'g', 0, 1000, true),
  ('carbohydrates', 'Carbs', 'nutrition', 'g', 0, 2000, true),
  ('total_fat', 'Fat', 'nutrition', 'g', 0, 1000, true),
  ('fiber', 'Fiber', 'nutrition', 'g', 0, 300, true),
  ('dietary_sugar', 'Sugar', 'nutrition', 'g', 0, 1000, true),
  ('sodium', 'Sodium', 'nutrition', 'mg', 0, 50000, true),
  ('caffeine', 'Caffeine', 'nutrition', 'mg', 0, 3000, true),
  ('dietary_water', 'Water', 'nutrition', 'fl_oz_us', 0, 1000, true),
  ('saturated_fat', 'Saturated fat', 'nutrition', 'g', 0, 500, false),
  ('monounsaturated_fat', 'Monounsaturated fat', 'nutrition', 'g', 0, 500, false),
  ('polyunsaturated_fat', 'Polyunsaturated fat', 'nutrition', 'g', 0, 500, false),
  ('cholesterol', 'Cholesterol', 'nutrition', 'mg', 0, 10000, false),
  ('calcium', 'Calcium', 'nutrition', 'mg', 0, null, false),
  ('copper', 'Copper', 'nutrition', 'mg', 0, null, false),
  ('folate', 'Folate', 'nutrition', 'mcg', 0, null, false),
  ('iron', 'Iron', 'nutrition', 'mg', 0, null, false),
  ('magnesium', 'Magnesium', 'nutrition', 'mg', 0, null, false),
  ('manganese', 'Manganese', 'nutrition', 'mg', 0, null, false),
  ('niacin', 'Niacin', 'nutrition', 'mg', 0, null, false),
  ('pantothenic_acid', 'Pantothenic acid', 'nutrition', 'mg', 0, null, false),
  ('phosphorus', 'Phosphorus', 'nutrition', 'mg', 0, null, false),
  ('potassium', 'Potassium', 'nutrition', 'mg', 0, null, false),
  ('riboflavin', 'Riboflavin', 'nutrition', 'mg', 0, null, false),
  ('selenium', 'Selenium', 'nutrition', 'mcg', 0, null, false),
  ('thiamin', 'Thiamin', 'nutrition', 'mg', 0, null, false),
  ('vitamin_a', 'Vitamin A', 'nutrition', 'mcg', 0, null, false),
  ('vitamin_b12', 'Vitamin B12', 'nutrition', 'mcg', 0, null, false),
  ('vitamin_b6', 'Vitamin B6', 'nutrition', 'mg', 0, null, false),
  ('vitamin_c', 'Vitamin C', 'nutrition', 'mg', 0, null, false),
  ('vitamin_d', 'Vitamin D', 'nutrition', 'mcg', 0, null, false),
  ('vitamin_e', 'Vitamin E', 'nutrition', 'mg', 0, null, false),
  ('vitamin_k', 'Vitamin K', 'nutrition', 'mcg', 0, null, false),
  ('zinc', 'Zinc', 'nutrition', 'mg', 0, null, false),
  -- activity
  ('step_count', 'Steps', 'activity', 'count', 0, 100000, true),
  ('active_energy', 'Active energy', 'activity', 'kcal', 0, 10000, true),
  ('walking_running_distance', 'Walk/run distance', 'activity', 'mi', 0, 100, true),
  ('flights_climbed', 'Flights climbed', 'activity', 'count', 0, 1000, false),
  ('walking_speed', 'Walking speed', 'activity', 'mi/hr', 0, 10, false),
  ('walking_step_length', 'Step length', 'activity', 'in', 0, 60, false),
  ('walking_asymmetry_percentage', 'Walking asymmetry', 'activity', '%', 0, 100, false),
  ('walking_double_support_percentage', 'Double support', 'activity', '%', 0, 100, false),
  -- vitals
  ('heart_rate_avg', 'Heart rate (avg)', 'vitals', 'count/min', 20, 250, true),
  ('heart_rate_min', 'Heart rate (min)', 'vitals', 'count/min', 20, 250, false),
  ('heart_rate_max', 'Heart rate (max)', 'vitals', 'count/min', 20, 250, false),
  ('resting_heart_rate', 'Resting heart rate', 'vitals', 'count/min', 20, 200, true),
  ('respiratory_rate', 'Respiratory rate', 'vitals', 'count/min', 4, 60, true),
  ('blood_oxygen_saturation', 'Blood oxygen', 'vitals', '%', 50, 100, true),
  -- body / sleep / other
  ('weight_body_mass', 'Weight', 'body', 'lb', 50, 600, true),
  ('sleep_total_hr', 'Sleep', 'sleep', 'hr', 0, 24, true),
  ('headphone_audio_exposure', 'Headphone audio', 'other', 'dBASPL', 0, 150, false);

-- Day status: today and later = in_progress; otherwise override, else food logged or not.
create view public.day_status with (security_invoker = true) as
select
  c.day,
  case
    when c.day >= public.local_today() then 'in_progress'
    when o.status is not null then o.status
    when c.has_nutrition then 'complete'
    else 'incomplete'
  end as status,
  (o.status is not null and c.day < public.local_today()) as overridden,
  c.has_nutrition, c.has_sleep, c.has_vitals, c.has_activity, c.metric_count
from public.day_coverage c
left join public.day_overrides o on o.day = c.day;

-- Metrics usable for analysis: no outliers, nutrition only on complete days.
create view public.metrics_counted with (security_invoker = true) as
select m.day, m.metric, m.value, m.unit, k.category
from public.daily_metrics m
join public.metric_catalog k on k.metric = m.metric
join public.day_status s on s.day = m.day
where not m.is_outlier
  and s.status <> 'in_progress'
  and (k.category <> 'nutrition' or s.status = 'complete');

create view public.workout_set_metrics with (security_invoker = true) as
select
  ws.session_id, s.day, s.day_name, ws.exercise, ws.exercise_order, ws.set_no,
  ws.weight, ws.reps, ws.rir, ws.unilateral, ws.note,
  ws.weight * ws.reps * (case when ws.unilateral then 2 else 1 end) as tonnage,
  round(ws.weight * (1 + (ws.reps + coalesce(ws.rir, 0)) / 30.0), 1) as e1rm
from public.workout_sets ws
join public.workout_sessions s on s.session_id = ws.session_id;

create view public.exercise_session_summary with (security_invoker = true) as
select
  session_id, day, day_name, exercise,
  min(exercise_order) as exercise_order,
  count(*) as sets,
  max(weight) as top_weight,
  max(e1rm) as best_e1rm,
  sum(tonnage) as tonnage,
  round(avg(rir), 1) as avg_rir
from public.workout_set_metrics
group by session_id, day, day_name, exercise;
