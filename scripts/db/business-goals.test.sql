-- Business (ADR-042) and Goals (ADR-043) as the signed-in owner (role authenticated + RLS): add a business,
-- entries, a TikTok post with 24h/72h snapshots, an idea with its steps, a goal; a stranger sees none of it.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;
insert into public.businesses (name, kind) values ('TikTok Shop affiliate', 'tiktok_affiliate'), ('Tutoring', 'general');
insert into public.business_entries (business_id, day, kind, amount_cents) select id, '2026-12-01', 'revenue', 4000 from public.businesses where name = 'Tutoring';
insert into public.business_entries (business_id, day, kind, minutes) select id, '2026-12-01', 'hours', 90 from public.businesses where name = 'Tutoring';
insert into public.tiktok_posts (business_id, posted_on, link, item, hook, cost_cents, minutes)
  select id, '2026-12-07', 'https://www.tiktok.com/@x/video/1', 'Yellow cardigan', 'TikTok Shop find', 0, 25 from public.businesses where name = 'TikTok Shop affiliate';
insert into public.tiktok_snapshots (post_id, age, captured_on, views, clicks, orders, est_commission_cents)
  select id, '24h', '2026-12-08', 210, 4, 1, 350 from public.tiktok_posts;
insert into public.tiktok_snapshots (post_id, age, captured_on, views, clicks)
  select id, '72h', '2026-12-10', 300, null from public.tiktok_posts;
update public.tiktok_snapshots set settled_commission_cents = 350 where age = '24h';
insert into public.business_ideas (title) values ('Etsy digital planners');
insert into public.business_idea_steps (idea_id, status, reason, day) select id, 'idea', 'Saw demand in search', '2026-12-01' from public.business_ideas;
insert into public.business_idea_steps (idea_id, status, reason, day) select id, 'kill', 'Too crowded', '2026-12-08' from public.business_ideas;
insert into public.life_goals (quarter, area, title, metric, target) values ('2026-Q4', 'training', '40 workouts', 'workouts', 40);
insert into public.life_goals (quarter, area, title, target, manual_value, unit) values ('2026-Q4', 'life', 'Read 6 books', 6, 2, 'books');
update public.life_goals set manual_value = 3 where title = 'Read 6 books';
select t.assert((select count(*) = 2 from public.businesses), 'owner adds businesses');
select t.assert((select count(*) = 2 from public.tiktok_snapshots), 'owner records snapshots');
select t.assert((select clicks is null from public.tiktok_snapshots where age = '72h'), 'an unknown count stays blank');
select t.assert((select count(*) = 2 from public.business_idea_steps), 'idea history kept');
select t.assert((select manual_value = 3 from public.life_goals where title = 'Read 6 books'), 'owner updates manual progress');
delete from public.tiktok_posts;
select t.assert((select count(*) = 0 from public.tiktok_snapshots), 'deleting a post removes its snapshots');
reset role;
select t.raises($q$insert into public.tiktok_snapshots (post_id, age, captured_on) values (gen_random_uuid(), '48h', current_date)$q$, 'tiktok_snapshots_age_check', 'only 24h, 72h and final');
select t.raises($q$insert into public.business_entries (business_id, day, kind, amount_cents) select id, current_date, 'hours', 100 from public.businesses limit 1$q$, 'business_entries_check', 'hours are minutes, not money');
select t.raises($q$insert into public.life_goals (quarter, area, title, target) values ('2026-Q5', 'life', 'x', 1)$q$, 'life_goals_quarter_check', 'quarters are Q1-Q4');
select t.raises($q$insert into public.life_goals (quarter, area, title, metric, target) values ('2026-Q4', 'life', 'x', 'iq', 1)$q$, 'life_goals_metric_check', 'only the tracked metrics');

select set_config('request.jwt.claims', '{"email":"stranger@test","role":"authenticated"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.businesses) and (select count(*) = 0 from public.life_goals)
  and (select count(*) = 0 from public.business_ideas), 'a stranger sees no business or goal rows');
select t.raises($q$insert into public.life_goals (quarter, area, title, target) values ('2026-Q4', 'life', 'x', 1)$q$, 'row-level security', 'a stranger cannot add a goal');
reset role;
rollback;
