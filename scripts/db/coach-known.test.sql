-- "Knew this" (ADR-019): the owner can mark a detector flag known (and undo it) and mark a coach
-- notice known; nobody else can; feedback stays wrong | known.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.coach_flag_known (flag_key, title, detector, magnitude, evidence_to)
  values ('anomaly:step_count:down', 'Steps down', 'anomaly', 3.2, '2026-11-28')
  on conflict (flag_key) do update set magnitude = excluded.magnitude, marked_at = now();
insert into public.coach_flag_known (flag_key, title, detector, magnitude, evidence_to)
  values ('anomaly:step_count:down', 'Steps down', 'anomaly', 4.0, '2026-11-29')
  on conflict (flag_key) do update set magnitude = excluded.magnitude, marked_at = now();
reset role;
select t.assert((select count(*) = 1 and max(magnitude) = 4.0 from public.coach_flag_known), 'owner marks a flag known; re-marking replaces it');
set local role authenticated;
delete from public.coach_flag_known where flag_key = 'anomaly:step_count:down';
reset role;
select t.assert((select count(*) = 0 from public.coach_flag_known), 'owner undoes a mark');

select set_config('request.jwt.claims', '{"email":"stranger@test"}', true);
select t.raises($q$set local role authenticated; insert into public.coach_flag_known (flag_key, title, detector) values ('y', 'y', 'y')$q$, 'row-level security', 'a non-owner cannot mark flags');

insert into public.coach_notices (through_date, title, area, severity, confidence, evidence, refs, action, due)
  values ('2026-11-28', 'A finding', 'training', 'medium', 'medium', 'numbers here', '[]', 'do this', 'tomorrow');
update public.coach_notices set feedback = 'known';
select t.assert((select bool_and(feedback = 'known') from public.coach_notices), 'a coach notice can be marked known');
select t.raises($q$update public.coach_notices set feedback = 'meh'$q$, 'coach_notices_feedback_check', 'feedback is wrong or known');
rollback;
