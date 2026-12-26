-- Today's call (ADR-046): stored by the service role only, one row per day; the owner reads, nobody
-- else does, and the owner can't write (calls are the engine's record, scored by the evaluator).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
insert into public.coach_calls (day, kind, key, action, number, metric, direction, baseline, check_on)
  values ('2026-12-10', 'flag', 'sleep:short', 'Lights out by 23:00', 'Sleep 6.4 h a night', 'sleep_total_hr', 'up', 6.4, '2026-12-17');
select t.raises($q$insert into public.coach_calls (day, kind, key, action, check_on) values ('2026-12-10', 'run_plan', 'run_plan', 'Run the plan', '2026-12-17')$q$,
  'coach_calls_day_key', 'one call per day');
select t.raises($q$insert into public.coach_calls (day, kind, key, action, check_on, result) values ('2026-12-11', 'run_plan', 'run_plan', 'Run the plan', '2026-12-18', 'maybe')$q$,
  'coach_calls_result_check', 'result is worked, didnt, too_early or unscored');
update public.coach_calls set result = 'worked', before = 6.4, after = 7.1, evaluated_on = '2026-12-17' where key = 'sleep:short';

select t.as_owner();
set local role authenticated;
select t.assert((select count(*) = 1 and max(result) = 'worked' from public.coach_calls), 'the owner reads calls');
reset role;
select t.raises($q$set local role authenticated; insert into public.coach_calls (day, kind, key, action, check_on) values ('2026-12-12', 'run_plan', 'run_plan', 'Run the plan', '2026-12-19')$q$,
  'permission denied', 'the owner cannot write calls');

select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.coach_calls), 'a non-owner sees no calls');
reset role;
rollback;
