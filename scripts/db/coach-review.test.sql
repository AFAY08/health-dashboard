-- Coach review + logger upgrades (migration 20261128000003). Run by scripts/db/test.sh on a throwaway DB.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------------------------------------------------------------- workout clock
begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset
select t.assert((select started_at is not null from public.workout_sessions where session_id = :'sid'), 'Start today sets started_at');
update public.workout_sessions set started_at = now() - interval '62 minutes' where session_id = :'sid';
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 2, null, null);
select public.workout_finish(:'sid');
select t.assert((select duration_min between 61.9 and 62.1 from public.workout_sessions where session_id = :'sid'), 'Finish saves the duration (62 min)');
select public.workout_update_session(:'sid', public.local_today(), '07:30', null, 55);
select t.assert((select duration_min = 55 from public.workout_sessions where session_id = :'sid'), 'duration is editable');
select t.raises(format($q$select public.workout_update_session(%L, public.local_today(), '07:30', null, 900)$q$, :'sid'),
                'Duration must be 1-600 minutes', 'duration over 10 h refused');
rollback;

begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today() - 3, 'Anterior', '07:30', null) as sid \gset
select t.assert((select started_at is null from public.workout_sessions where session_id = :'sid'), 'back-logged session has no clock');
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 2, null, null);
select public.workout_finish(:'sid');
select t.assert((select duration_min is null from public.workout_sessions where session_id = :'sid'), 'back-logged session: duration stays null');
rollback;

begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset
update public.workout_sessions set started_at = now() - interval '13 hours' where session_id = :'sid';
select public.workout_save_set(:'sid', 'Bench', false, 1, 185, 5, 2, null, null);
select public.workout_finish(:'sid');
select t.assert((select duration_min is null from public.workout_sessions where session_id = :'sid'), 'a clock left running 13 h is not saved');
rollback;

-- ---------------------------------------------------------------- warmups
begin;
select t.seed_program();
select t.as_owner();
select public.workout_start(public.local_today(), 'Anterior', '07:30', null) as sid \gset
select public.workout_save_set(:'sid', 'Bench', true, 1, 135, 8, 3, 2, 'easy');
select t.assert((select rir is null and rest_min is null and note is null from public.workout_sets
                  where session_id = :'sid' and is_warmup and set_no = 1), 'warmup keeps weight and reps only');
select t.raises(format($q$select public.workout_save_set(%L, 'Bench', true, 11, 135, 8)$q$, :'sid'), 'At most 10 warmup sets', '11th warmup refused');
select public.workout_save_set(:'sid', 'Bench', false, 2, 185, 5, 2, 2.4, null);
select t.assert((select rest_min = 2.4 from public.workout_sets where session_id = :'sid' and not is_warmup and set_no = 2), 'working set keeps measured rest');
rollback;

-- ---------------------------------------------------------------- exercise notes
begin;
select t.seed_program();
select t.as_owner();
select public.exercise_save_notes('Bench', 'Feet planted, pinkies on the rings, touch at the sternum.', false);
select t.assert((select how_i_do_it like 'Feet planted%' and how_updated_at is not null from public.exercise_catalog where name = 'Bench'), 'notes saved');
select t.assert((select count(*) from public.movement_events where exercise = 'Bench') = 0, 'a plain edit is not a technique change');
select t.raises($q$select public.exercise_save_notes('Bench', 'Feet planted, pinkies on the rings, touch at the sternum.', false)$q$, 'Nothing changed', 'same text refused');
select public.exercise_save_notes('Bench', 'Close grip now.', true);
select t.assert((select count(*) from public.movement_events where exercise = 'Bench' and kind = 'form_reset' and day = public.local_today()) = 1,
                'technique change logs a form_reset today');
select set_config('request.jwt.claims', '{"email":"someone@else"}', false);
select t.raises($q$select public.exercise_save_notes('Bench', 'x', false)$q$, 'not authorized', 'only the owner saves notes');
rollback;

-- ---------------------------------------------------------------- reviews, notices, questions
begin;
select public.submit_coach_analysis(public.local_today() - 1, now(), '{"summary": "No flags.", "insights": []}'::jsonb, 'test', null, null,
  '{"memory_md": "m", "reviews": [
      {"flag_key": "sleep:avg", "verdict": "disagree", "reason": "Two nights were travel; see the note.", "flag": {"detector": "sleep", "severity": "medium"}},
      {"flag_key": "gaps:rir", "verdict": "agree", "reason": "Two sets have no RIR.", "flag": {"detector": "gaps", "severity": "low"}}],
    "notices": [{"title": "Elbow mentioned twice after curls", "area": "training", "severity": "medium", "confidence": "medium",
      "evidence": "Notes on 2 days mention the elbow after curls.", "refs": [{"kind": "day", "id": "2026-11-27"}],
      "action": "Swap to hammer curls next Posterior.", "due": "next Posterior session"}]}'::jsonb) as a1 \gset
select t.assert((select status from public.coach_flag_reviews where flag_key = 'sleep:avg') = 'open', 'a disagreement waits for the owner');
select t.assert((select status from public.coach_flag_reviews where flag_key = 'gaps:rir') = 'closed', 'an agreement needs nothing');
select t.assert((select count(*) from public.coach_notices where analysis_id = :'a1') = 1, 'coach flag stored');
select public.submit_coach_analysis(public.local_today() - 1, now(), '{"summary": "x", "insights": []}'::jsonb, 'test', null, null,
  '{"memory_md": "m", "reviews": [{"flag_key": "sleep:avg", "verdict": "disagree", "reason": "Still travel.", "flag": {"detector": "sleep", "severity": "medium"}}]}'::jsonb);
select t.assert((select count(*) from public.coach_flag_reviews where flag_key = 'sleep:avg' and status = 'open') = 1, 'one open disagreement per key');
select t.assert((select count(*) from public.coach_flag_reviews where flag_key = 'sleep:avg' and status = 'superseded') = 1, 'the older one is superseded');
select t.raises($q$select public.submit_coach_analysis(public.local_today() - 1, now(), '{"summary": "x", "insights": []}'::jsonb, 'test', null, null,
  '{"memory_md": "m", "questions": [{"question": "q1?"}, {"question": "q2?"}, {"question": "q3?"}, {"question": "q4?"}, {"question": "q5?"}, {"question": "q6?"}]}'::jsonb)$q$,
  'at most 5 questions per run', 'six questions refused');
select public.submit_coach_analysis(public.local_today() - 1, now(), '{"summary": "x", "insights": []}'::jsonb, 'test', null, null,
  '{"memory_md": "m", "questions": [{"question": "q1?"}, {"question": "q2?"}, {"question": "q3?"}, {"question": "q4?"}, {"question": "q5?"}]}'::jsonb);
select t.assert((select count(*) from public.coach_questions where status = 'open') = 5, 'five questions accepted');
rollback;
