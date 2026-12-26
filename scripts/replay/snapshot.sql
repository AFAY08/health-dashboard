-- The replay snapshot (refine 2, Part 1): the coach's raw rows as one JSON object (CoachRaw), read-only.
-- Run it in the Supabase SQL editor or with the MCP execute_sql, save the `snapshot` value to
-- .replay/snapshot.json (gitignored: it holds real health data, never commit it), then `npm run replay`.
-- v7's SQL verdicts are read as of now; the replay says so.
with cfg as (select (select value from public.app_config where key = 'day_one') as day_one,
                    ((now() at time zone 'America/New_York')::date - 1)::text as through)
select json_build_object(
  'through', (select through from cfg),
  'dayOne', (select day_one from cfg),
  'schedule', (select value from public.profile where key = 'schedule'),
  'sets', (select coalesce(json_agg(json_build_object('session_id', session_id, 'day', day, 'day_name', day_name, 'exercise', exercise,
      'exercise_order', exercise_order, 'set_no', set_no, 'weight', weight::float, 'reps', reps, 'rir', rir::float, 'is_warmup', is_warmup,
      'rest_min', rest_min::float, 'e1rm', e1rm::float, 'session_started', session_started) order by day, session_id, exercise_order, set_no), '[]')
    from public.workout_set_metrics where day > (now()::date - 180)),
  'program', (select coalesce(json_agg(json_build_object('day_name', day_name, 'exercise', exercise, 'sets', sets, 'order', ex_order, 'rep_min', rep_min, 'rep_max', rep_max)), '[]') from public.v7_program_as_of(null)),
  'movements', (select coalesce(json_agg(m), '[]') from public.v7_movement_status(null) m where m.in_program),
  'stallCards', (select coalesce(json_agg(s), '[]') from public.v7_stall_cards(null) s),
  'weights', (select coalesce(json_agg(json_build_object('day', day, 'value', value::float) order by day), '[]') from public.metrics_counted where metric = 'weight_body_mass' and day > now()::date - 120),
  'rhr', (select coalesce(json_agg(json_build_object('day', day, 'value', value::float) order by day), '[]') from public.metrics_counted where metric = 'resting_heart_rate' and day > now()::date - 90),
  'steps', (select coalesce(json_agg(json_build_object('day', day, 'value', value::float) order by day), '[]') from public.metrics_counted where metric = 'step_count' and day > now()::date - 90),
  'caffeine', (select coalesce(json_agg(json_build_object('day', day, 'value', value::float) order by day), '[]') from public.metrics_counted where metric = 'caffeine' and day > now()::date - 90),
  'nights', (select coalesce(json_agg(json_build_object('day', day, 'total_sleep_hr', total_sleep_hr::float, 'sleep_start', sleep_start) order by day), '[]') from public.sleep_sessions where day > now()::date - 90),
  'notes', (select coalesce(json_agg(json_build_object('id', id, 'day', day, 'category', category, 'text', text)), '[]') from public.journal_entries where deleted_at is null and day > now()::date - 90),
  'goals', (select json_build_object('goal', goal, 'focus', coalesce(focus, ''), 'weekly_gain_lb', weekly_gain_lb::float, 'weekly_rate_pct', weekly_rate_pct::float,
      'sleep_target_hr', sleep_target_hr::float, 'bedtime_target', bedtime_target::text, 'steps_target', steps_target::float) from public.coach_goals limit 1),
  'liftGoals', (select coalesce(json_agg(json_build_object('exercise', exercise, 'target_weight', target_weight::float, 'target_reps', target_reps, 'by_date', by_date, 'note', note)), '[]') from public.lift_goals),
  'commitments', (select coalesce(json_agg(json_build_object('id', id, 'created_on', created_on, 'domain', domain, 'text', text, 'target', target, 'check_on', check_on,
      'status', status, 'status_source', status_source, 'outcome', outcome, 'area_id', area_id) order by created_on), '[]') from public.coach_commitments),
  'areas', (select coalesce(json_agg(a), '[]') from public.life_areas a),
  'checkins', (select coalesce(json_agg(json_build_object('area_id', area_id, 'day', day, 'value', value::float, 'note', note)), '[]') from public.area_checkins),
  'flags', (select coalesce(json_agg(f), '[]') from public.data_flags f where cleared_at is null),
  'actions', '[]'::json, 'corrections', '[]'::json, 'questions', '[]'::json,
  'sessionNotes', (select coalesce(json_agg(json_build_object('session_id', session_id, 'day', day, 'day_name', day_name, 'session_note', session_note,
      'started_at', started_at, 'duration_min', duration_min::float, 'exercise_sequence', exercise_sequence) order by day), '[]') from public.workout_sessions where day > now()::date - 180),
  'nutrition', (select coalesce(json_agg(json_build_object('day', s.day, 'kcal', (select value::float from public.daily_metrics m where m.day = s.day and m.metric = 'dietary_energy'),
      'protein', (select value::float from public.daily_metrics m where m.day = s.day and m.metric = 'protein'), 'overridden', s.overridden, 'status', s.status) order by s.day), '[]')
    from public.day_status s where s.day > now()::date - 90),
  'calls', (select coalesce(json_agg(c order by c.day desc), '[]') from public.coach_calls c),
  'flagLog', (select coalesce(json_agg(json_build_object('key', key, 'through_date', through_date, 'severity', severity, 'magnitude', magnitude::float, 'shown', shown)), '[]') from public.coach_flag_log),
  'changes', (select coalesce(json_agg(c), '[]') from public.coach_changes c),
  'known', (select coalesce(json_agg(k), '[]') from public.coach_flag_known k),
  'targetReviews', (select coalesce(json_agg(json_build_object('target', target, 'value', value, 'choice', choice, 'decided_on', decided_on)), '[]') from public.coach_target_reviews)
) as snapshot;
