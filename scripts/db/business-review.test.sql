-- The weekly business review (ADR-044): public.business_review writes Data > Business's coaching notes; run by
-- the owner's chat (the database admin). The browser's role reads the notes, never writes them.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select public.business_review($j${ "week": "2026-11-09", "as_of": "2026-11-15",
  "notes": [ "Median views at 72h rose to 410 from 280.", "Gym gear posts beat desk gear 2 to 1 on views." ] }$j$::jsonb);
select public.business_review($j${ "week": "2026-11-09", "as_of": "2026-11-15", "notes": [ "Median views at 72h rose to 410." ] }$j$::jsonb);
select t.assert((select count(*) = 1 from public.business_notes where week_start = '2026-11-09'), 're-running replaces the week''s notes');
select t.raises($q$select public.business_review('{"week":"2026-11-10","as_of":"2026-11-15","notes":["x"]}'::jsonb)$q$, 'Monday', 'a week starts on Monday');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-20","notes":["x"]}'::jsonb)$q$, 'fall in that week', 'as_of inside the week');
select t.raises($q$select public.business_review('{"week":"2999-01-07","as_of":"2999-01-07","notes":["x"]}'::jsonb)$q$, 'future', 'no future days');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-15","notes":[]}'::jsonb)$q$, '1 to 6', 'at least one note');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-15","notes":["x"],"revenue":5}'::jsonb)$q$, 'only week, as_of and notes', 'no extra fields');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-15","notes":["Paid to card ending 4821"]}'::jsonb)$q$, 'account or card number', 'no card numbers');
-- The errors tell the chat what to send (improvement pass): the Monday on or before as_of, and which note.
select t.raises($q$select public.business_review('{"week":"2026-11-16","as_of":"2026-11-15","notes":["x"]}'::jsonb)$q$, 'send week 2026-11-09', 'a Sunday run that sent tomorrow is told the right Monday');
select t.raises($q$select public.business_review('{"week":"2026-11-10","as_of":"2026-11-15","notes":["x"]}'::jsonb)$q$, 'send week 2026-11-09', 'a non-Monday is told the right Monday');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-15","notes":["ok","   "]}'::jsonb)$q$, 'note 2 must be text', 'a blank note is named');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-15","notes":["ok","Paid to card ending 4821"]}'::jsonb)$q$, 'note 2 contains an account', 'a card number is named');
select t.assert((select count(*) = 1 and min(body) = 'Median views at 72h rose to 410.' from public.business_notes where week_start = '2026-11-09'), 'a failed re-run leaves the saved notes');

select t.as_owner();
set local role authenticated;
select t.assert((select count(*) = 1 from public.business_notes), 'owner reads the review');
select t.raises($q$select public.business_review('{"week":"2026-11-09","as_of":"2026-11-15","notes":["x"]}'::jsonb)$q$, 'permission denied', 'the browser role cannot write the review');
select t.raises($q$insert into public.business_notes (week_start, position, body, written_on) values ('2026-11-16', 1, 'x', '2026-11-16')$q$, 'permission denied', 'the browser role cannot write notes');
reset role;
select set_config('request.jwt.claims', '{"email":"stranger@test","role":"authenticated"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.business_notes), 'a stranger sees no notes');
reset role;
rollback;
