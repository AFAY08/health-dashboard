-- Training Philosophy v7: seed. Part 3 muscles/actions and a starting ledger for the current program.
-- The doc text itself is written to philosophy_versions by the app from src/lib/philosophy.ts (single source).

insert into public.muscles (muscle, display_name, sort) values ('chest', 'Chest', 0), ('front_delt', 'Front delt', 1), ('side_delt', 'Side delt', 2), ('rear_delt', 'Rear delt', 3), ('traps', 'Traps', 4), ('lats', 'Lats', 5), ('triceps', 'Triceps', 6), ('biceps', 'Biceps', 7), ('abs', 'Abs', 8), ('obliques', 'Obliques', 9), ('quads', 'Quads', 10), ('hamstrings', 'Hamstrings', 11), ('erectors', 'Erectors / lower back', 12), ('glutes', 'Glutes', 13), ('gastrocnemius', 'Calves: gastrocnemius', 14), ('soleus', 'Calves: soleus', 15), ('adductors', 'Adductors', 16), ('forearms', 'Forearms', 17);

insert into public.actions (action, muscle, display_name, note, optional, sort) values
  ('chest_across', 'chest', 'Arm across the body (elbow wide to midline)', 'Pec deck, flat press', false, 0),
  ('chest_up_in', 'chest', 'Arm up and in (clavicular line)', 'Low-to-high fly, tucked incline press', false, 1),
  ('front_delt_raise', 'front_delt', 'Arm up and forward', 'Shoulder press. Rule 6: pressing may already cover it', false, 2),
  ('side_delt_abduct', 'side_delt', 'Arm out to the side', 'Lateral raise', false, 3),
  ('rear_delt_flared_pull', 'rear_delt', 'Arm back, elbow flared, scapula free', 'Flared row, no forced retraction', false, 4),
  ('traps_scapula', 'traps', 'Scapula movement / retraction', 'Flared row with hard retraction', false, 5),
  ('lats_from_above', 'lats', 'Elbow down into the body from overhead', 'Pulldown pattern', false, 6),
  ('lats_from_front', 'lats', 'Elbow back into the body from in front', 'Row with elbow tucked', false, 7),
  ('triceps_overhead', 'triceps', 'Elbow extension, upper arm overhead', 'Overhead extension. If only one triceps movement, this one', false, 8),
  ('triceps_at_side', 'triceps', 'Elbow extension, upper arm at or behind side', 'Pushdown, single-arm extension from the side', false, 9),
  ('biceps_flexion', 'biceps', 'Elbow flexion / supination', 'One curl', false, 10),
  ('abs_flexion', 'abs', 'Spinal flexion', 'One crunch', false, 11),
  ('obliques_rotation', 'obliques', 'Trunk rotation / side bend', 'Anything resisting rotation or lateral flexion', false, 12),
  ('quads_knee_ext', 'quads', 'Knee extension', 'Leg extension; press/squat (rectus femoris little)', false, 13),
  ('hamstrings_knee_flex', 'hamstrings', 'Knee flexion', 'Curl (seated lengthens the two-joint hamstrings)', false, 14),
  ('hamstrings_hip_ext', 'hamstrings', 'Hip extension (hinge)', 'Hinge. Also covers erectors and glutes', false, 15),
  ('erectors_resist_flexion', 'erectors', 'Resist spinal flexion under load', 'Covered by a hinge; direct work only if no hinge', false, 16),
  ('glutes_hip_ext_bottom', 'glutes', 'Hip extension, hard at the bottom', 'Hinge', false, 17),
  ('glutes_hip_ext_top', 'glutes', 'Hip extension, hard at the top', 'Thrust. Worth adding only if glutes are a priority', true, 18),
  ('calves_straight_knee', 'gastrocnemius', 'Plantarflexion, straight knee', 'Standing/straight-leg raise covers gastroc and soleus', false, 19),
  ('soleus_bent_knee', 'soleus', 'Plantarflexion, bent knee', 'Seated raise: extra soleus, optional (Rule 6)', true, 20),
  ('adductors_adduct', 'adductors', 'Leg in toward the midline', 'Adductor machine, if you want it direct', false, 21),
  ('forearms_grip', 'forearms', 'Grip, wrist flexion/extension', 'Incidental on pulls; direct work is preference', true, 22);

insert into public.exercise_muscle_credits (exercise, muscle, role, credit, status, source, note) values
  ('Flat Bench', 'chest', 'limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS', null),
  ('Flat Bench', 'triceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Flat Bench', 'front_delt', 'passenger', 0.5, 'provisional', 'seed', 'Part 3: chest press is partial front delt coverage at best'),
  ('Hack Squat', 'quads', 'limiter', 1, 'provisional', 'seed', null),
  ('Hack Squat', 'glutes', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Lateral Raise Machine', 'side_delt', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Seated Low to High Fly', 'chest', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Seated Low to High Fly', 'front_delt', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Single Arm Cuffed Tricep Extension', 'triceps', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Overhead Smith Machine Press', 'front_delt', 'limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS', null),
  ('Overhead Smith Machine Press', 'triceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Overhead Smith Machine Press', 'side_delt', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Ab Crunch Machine', 'abs', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Single Leg Extension', 'quads', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Lat Pulldown', 'lats', 'limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS', null),
  ('Lat Pulldown', 'biceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Single Arm Dumbbell Curl', 'biceps', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('T Bar Row', 'rear_delt', 'co_limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS', null),
  ('T Bar Row', 'traps', 'co_limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS', null),
  ('T Bar Row', 'biceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('T Bar Row', 'lats', 'passenger', 0, 'provisional', 'seed', 'Part 3: flared row does not load the lats'),
  ('Hamstring Curl', 'hamstrings', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Single Arm Chest Supported Lat Row', 'lats', 'limiter', 1, 'confirmed', 'lifter: old sheet LIMITERS', null),
  ('Single Arm Chest Supported Lat Row', 'biceps', 'passenger', 0.5, 'provisional', 'seed', null),
  ('Single Arm Cable Hammer Curl', 'biceps', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Machine Oblique Crunch', 'obliques', 'limiter', 1, 'confirmed', 'isolation (Part 4)', null),
  ('Single Leg Straight Calf Press', 'gastrocnemius', 'co_limiter', 1, 'provisional', 'seed', null),
  ('Single Leg Straight Calf Press', 'soleus', 'co_limiter', 1, 'provisional', 'seed', null);

insert into public.exercise_actions (exercise, action, status, source) values
  ('Flat Bench', 'chest_across', 'provisional', 'seed'),
  ('Hack Squat', 'quads_knee_ext', 'provisional', 'seed'),
  ('Lateral Raise Machine', 'side_delt_abduct', 'confirmed', 'seed'),
  ('Seated Low to High Fly', 'chest_up_in', 'confirmed', 'seed'),
  ('Single Arm Cuffed Tricep Extension', 'triceps_at_side', 'provisional', 'seed'),
  ('Overhead Smith Machine Press', 'front_delt_raise', 'confirmed', 'seed'),
  ('Ab Crunch Machine', 'abs_flexion', 'confirmed', 'seed'),
  ('Single Leg Extension', 'quads_knee_ext', 'confirmed', 'seed'),
  ('Lat Pulldown', 'lats_from_above', 'confirmed', 'seed'),
  ('Single Arm Dumbbell Curl', 'biceps_flexion', 'confirmed', 'seed'),
  ('T Bar Row', 'rear_delt_flared_pull', 'confirmed', 'seed'),
  ('T Bar Row', 'traps_scapula', 'confirmed', 'seed'),
  ('Hamstring Curl', 'hamstrings_knee_flex', 'confirmed', 'seed'),
  ('Single Arm Chest Supported Lat Row', 'lats_from_front', 'confirmed', 'seed'),
  ('Single Arm Cable Hammer Curl', 'biceps_flexion', 'confirmed', 'seed'),
  ('Machine Oblique Crunch', 'obliques_rotation', 'confirmed', 'seed'),
  ('Single Leg Straight Calf Press', 'calves_straight_knee', 'confirmed', 'seed');

insert into public.limiter_questions (exercise, muscle, question) values
  ('Hack Squat', 'quads', 'When a hack squat set ends, what gives out first: quads, glutes, or something else? Where in the rep does it stall?'),
  ('Single Leg Straight Calf Press', 'gastrocnemius', 'On the straight-leg calf press, does the set end in the calves themselves, and do they give out together (gastroc and soleus), or does something else end it?'),
  ('Single Arm Cuffed Tricep Extension', 'triceps', 'On the cuffed tricep extension, where is your upper arm: at your side, behind you, or overhead? That decides which triceps action it covers.'),
  ('Abductor Machine', null, 'Hip abduction isn''t one of the actions in Part 3, so the abductor machine counts toward no tracked muscle. Keep it as a preference, or did you mean adductors?');
