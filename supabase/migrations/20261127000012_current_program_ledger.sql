-- Ledger for an example Anterior / Posterior program.
-- Old program entries go; isolations are confirmed; compounds start provisional with a question (Part 4).
delete from public.exercise_muscle_credits where exercise in ('Flat Bench', 'Hack Squat', 'Lateral Raise Machine', 'Seated Low to High Fly', 'Single Arm Cuffed Tricep Extension', 'Overhead Smith Machine Press', 'Ab Crunch Machine', 'Single Leg Extension', 'Single Arm Dumbbell Curl', 'T Bar Row', 'Single Arm Chest Supported Lat Row', 'Single Arm Cable Hammer Curl', 'Machine Oblique Crunch', 'Single Leg Straight Calf Press');
delete from public.exercise_actions where exercise in ('Flat Bench', 'Hack Squat', 'Lateral Raise Machine', 'Seated Low to High Fly', 'Single Arm Cuffed Tricep Extension', 'Overhead Smith Machine Press', 'Ab Crunch Machine', 'Single Leg Extension', 'Single Arm Dumbbell Curl', 'T Bar Row', 'Single Arm Chest Supported Lat Row', 'Single Arm Cable Hammer Curl', 'Machine Oblique Crunch', 'Single Leg Straight Calf Press');
delete from public.limiter_questions where status = 'open' and exercise in ('Flat Bench', 'Hack Squat', 'Lateral Raise Machine', 'Seated Low to High Fly', 'Single Arm Cuffed Tricep Extension', 'Overhead Smith Machine Press', 'Ab Crunch Machine', 'Single Leg Extension', 'Single Arm Dumbbell Curl', 'T Bar Row', 'Single Arm Chest Supported Lat Row', 'Single Arm Cable Hammer Curl', 'Machine Oblique Crunch', 'Single Leg Straight Calf Press');

insert into public.exercise_muscle_credits (exercise, muscle, role, credit, status, source, note) values
  ('Bench', 'chest', 'limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS (Flat Bench)', null),
  ('Bench', 'triceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Bench', 'front_delt', 'passenger', 0.5, 'provisional', 'seed', 'Part 3: a chest press is partial front delt coverage at best'),
  ('Barbell Squat', 'quads', 'limiter', 1, 'provisional', 'seed', null),
  ('Barbell Squat', 'glutes', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Barbell Squat', 'adductors', 'passenger', 0.5, 'provisional', 'seed', 'wide stance, toes out'),
  ('Cable Lateral Raise', 'side_delt', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Low to High Cable Fly', 'chest', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Low to High Cable Fly', 'front_delt', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Cuffed Tricep Extension', 'triceps', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Leg Extension', 'quads', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Dumbbell Shoulder Press', 'front_delt', 'limiter', 1, 'provisional', 'seed', null),
  ('Dumbbell Shoulder Press', 'triceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Dumbbell Shoulder Press', 'side_delt', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Cable Crunch', 'abs', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Lat Pulldown', 'biceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Dumbbell Curl', 'biceps', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Flared Machine Row', 'rear_delt', 'co_limiter', 1, 'provisional', 'seed', 'Part 3/4 example: flared row, rear delts and traps'),
  ('Flared Machine Row', 'traps', 'co_limiter', 1, 'provisional', 'seed', 'Part 3/4 example: flared row, rear delts and traps'),
  ('Flared Machine Row', 'biceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Flared Machine Row', 'lats', 'passenger', 0, 'provisional', 'seed', 'Part 3: a flared row does not load the lats'),
  ('SLDL', 'hamstrings', 'limiter', 1, 'provisional', 'seed', null),
  ('SLDL', 'glutes', 'passenger', 0.5, 'provisional', 'seed', null),
  ('SLDL', 'erectors', 'passenger', 0.5, 'provisional', 'seed', 'Part 3: the hinge covers the erectors'),
  ('Lat Chest Supported Low Row', 'lats', 'limiter', 1, 'provisional', 'seed', null),
  ('Lat Chest Supported Low Row', 'biceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Cable Hammer Curl', 'biceps', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Cable Bicep Supination', 'biceps', 'limiter', 1, 'provisional', 'seed', 'supination is a biceps function (Part 3)'),
  ('Wrist Curl', 'forearms', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Wrist Extension', 'forearms', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Straight Leg Calf Press', 'gastrocnemius', 'co_limiter', 1, 'provisional', 'seed', null),
  ('Straight Leg Calf Press', 'soleus', 'co_limiter', 1, 'provisional', 'seed', null)
on conflict (exercise, muscle) do nothing;

insert into public.exercise_actions (exercise, action, status, source) values
  ('Bench', 'chest_across', 'provisional', 'seed'),
  ('Barbell Squat', 'quads_knee_ext', 'provisional', 'seed'),
  ('Barbell Squat', 'glutes_hip_ext_bottom', 'provisional', 'seed'),
  ('Cable Lateral Raise', 'side_delt_abduct', 'confirmed', 'seed'),
  ('Low to High Cable Fly', 'chest_up_in', 'confirmed', 'seed'),
  ('Cuffed Tricep Extension', 'triceps_at_side', 'provisional', 'seed'),
  ('Leg Extension', 'quads_knee_ext', 'confirmed', 'seed'),
  ('Dumbbell Shoulder Press', 'front_delt_raise', 'confirmed', 'seed'),
  ('Cable Crunch', 'abs_flexion', 'confirmed', 'seed'),
  ('Dumbbell Curl', 'biceps_flexion', 'confirmed', 'seed'),
  ('Flared Machine Row', 'rear_delt_flared_pull', 'provisional', 'seed'),
  ('Flared Machine Row', 'traps_scapula', 'provisional', 'seed'),
  ('SLDL', 'hamstrings_hip_ext', 'confirmed', 'seed'),
  ('SLDL', 'erectors_resist_flexion', 'confirmed', 'seed'),
  ('SLDL', 'glutes_hip_ext_bottom', 'confirmed', 'seed'),
  ('Lat Chest Supported Low Row', 'lats_from_front', 'provisional', 'seed'),
  ('Cable Hammer Curl', 'biceps_flexion', 'confirmed', 'seed'),
  ('Cable Bicep Supination', 'biceps_flexion', 'provisional', 'seed'),
  ('Wrist Curl', 'forearms_grip', 'confirmed', 'seed'),
  ('Wrist Extension', 'forearms_grip', 'confirmed', 'seed'),
  ('Straight Leg Calf Press', 'calves_straight_knee', 'confirmed', 'seed')
on conflict (exercise, action) do nothing;

insert into public.limiter_questions (exercise, muscle, question) values
  ('Barbell Squat', 'quads', 'When a squat set ends, what gives out first: quads, glutes, adductors, or your back? Where in the rep does it stall?'),
  ('Dumbbell Shoulder Press', 'front_delt', 'On the dumbbell shoulder press, what gives out first: front delts or triceps?'),
  ('Flared Machine Row', 'rear_delt', 'On the flared machine row, do you retract your shoulder blades hard, or let them move freely? (Part 3: hard retraction makes it mostly traps; free makes it more rear delt.) Do rear delts and traps give out together?'),
  ('SLDL', 'hamstrings', 'What ends an SLDL set: hamstrings, glutes, lower back, or grip? Do you use straps?'),
  ('Lat Chest Supported Low Row', 'lats', 'On the chest-supported low row, does your elbow travel back into your body (lats), or flare out?'),
  ('Straight Leg Calf Press', 'gastrocnemius', 'On the straight-leg calf press, does the set end in the calves themselves, and do they give out together?'),
  ('Cuffed Tricep Extension', 'triceps', 'On the cuffed tricep extension, where is your upper arm: at your side, behind you, or overhead? That decides which triceps action it covers.'),
  ('Cable Bicep Supination', null, 'What does the cable bicep supination movement look like: is the elbow bent and the forearm rotating against the cable? It''s provisionally counted as a biceps set.');
