-- The Sunday review (ADR-049): finance_sync reports unlinked accounts; the owner edits bills and the cushion;
-- business_sunday saves the screenshots' readings (admin only), never overwriting a known number with unknown.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
-- finance_sync: "unlinked" is stored per sync day and returned; [] clears it; labels only.
select t.assert((select public.finance_sync($j${ "run": "weekly", "as_of": "2026-11-15", "week": { "start": "2026-11-09", "spend": {} },
  "balances": [ { "account": "Chase checking", "kind": "checking", "balance_cents": 412300 } ], "unlinked": [ "Discover card" ] }$j$::jsonb)->'unlinked' = '["Discover card"]'::jsonb), 'the sync reports the unlinked card');
select t.assert((select count(*) = 1 from public.finance_unlinked where as_of = '2026-11-15'), 'unlinked stored for the sync day');
select t.assert((select public.finance_sync($j${ "run": "weekly", "as_of": "2026-11-15", "week": { "start": "2026-11-09", "spend": {} }, "unlinked": [] }$j$::jsonb)->'unlinked' = '[]'::jsonb), 'an empty list clears it');
select t.assert((select (public.finance_sync($j${ "run": "weekly", "as_of": "2026-11-15", "week": { "start": "2026-11-09", "spend": {} } }$j$::jsonb)->>'ok')::boolean), 'the old payload (no unlinked) still works');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{}},"unlinked":["Card 4821"]}'::jsonb)$q$, 'letters only', 'no numbers in an unlinked label');

-- business_sunday: creates a post it hasn't seen, finds it again by day + item, keeps known numbers.
insert into public.businesses (name, kind) values ('TikTok Shop affiliate', 'tiktok_affiliate');
select t.assert((select (public.business_sunday($j${ "captured_on": "2026-12-06", "minutes": 240,
  "posts": [ { "posted_on": "2026-12-01", "item": "Yellow cardigan", "hook": "TikTok Shop find", "views": 1830, "clicks": 41, "orders": 2, "est_cents": 712, "settled_cents": null } ] }$j$::jsonb)->>'created')::int = 1), 'a new post is created from the screenshot');
select public.business_sunday($j${ "captured_on": "2026-12-06", "posts": [ { "posted_on": "2026-12-01", "item": "yellow CARDIGAN", "views": null, "clicks": null, "orders": 3 } ] }$j$::jsonb);
select t.assert((select count(*) = 1 from public.tiktok_posts), 'the same post is found again by day and item');
select t.assert((select views = 1830 and clicks = 41 and orders = 3 and est_commission_cents = 712 and settled_commission_cents is null from public.tiktok_readings),
  'unknown never overwrites a known number; a known one updates');
select t.assert((select minutes = 240 from public.business_entries where kind = 'hours' and note = 'Sunday review'), 'the week''s hours are saved');
select public.business_sunday($j${ "captured_on": "2026-12-06", "minutes": 300, "posts": [] }$j$::jsonb);
select t.assert((select count(*) = 1 and min(minutes) = 300 from public.business_entries where kind = 'hours' and note = 'Sunday review'), 're-running replaces the day''s hours');
select t.assert((select count(*) = 0 from public.tiktok_snapshots), 'a Sunday reading is not a 24h or 72h snapshot');
select t.raises($q$select public.business_sunday('{"captured_on":"2026-12-06","posts":[{"posted_on":"2026-12-01","item":"x","views":12.5}]}'::jsonb)$q$, 'whole number', 'counts are whole numbers');
select public.business_sunday($j${ "captured_on": "2026-12-06", "minutes": 300.0, "posts": [ { "posted_on": "2026-12-01", "item": "Yellow cardigan", "views": 1900.0 } ] }$j$::jsonb);
select t.assert((select views = 1900 from public.tiktok_readings), 'a whole number written as 1900.0 is accepted');
select t.raises($q$select public.business_sunday('{"captured_on":"2026-12-06","posts":[{"posted_on":"2026-12-01","item":"x","views":3000000000}]}'::jsonb)$q$, 'whole number', 'a count past the integer range says so');
select public.business_sunday(jsonb_build_object('captured_on', '2026-12-06', 'posts', jsonb_build_array(jsonb_build_object('posted_on', '2026-12-02', 'item', repeat('a', 130)))));
select public.business_sunday(jsonb_build_object('captured_on', '2026-12-06', 'posts', jsonb_build_array(jsonb_build_object('posted_on', '2026-12-02', 'item', repeat('a', 130)))));
select t.assert((select count(*) = 1 from public.tiktok_posts where posted_on = '2026-12-02'), 'a long item name is found again on a re-run');
select t.raises($q$select public.business_sunday('{"captured_on":"2026-12-06","posts":[{"posted_on":"2026-12-07","item":"x"}]}'::jsonb)$q$, 'after captured_on', 'a post can''t be newer than its screenshot');
select t.raises($q$select public.business_sunday('{"business":"Nope","captured_on":"2026-12-06","posts":[]}'::jsonb)$q$, 'no business named', 'the business must exist');
select t.raises($q$select public.business_sunday('{"captured_on":"2999-01-01","posts":[]}'::jsonb)$q$, 'not in the future', 'no future captures');

select public.finance_sync($j${ "run": "weekly", "as_of": "2026-11-15", "week": { "start": "2026-11-09", "spend": {} }, "unlinked": [ "Discover card" ] }$j$::jsonb);

-- The owner (browser role): reads the new tables, edits bills and the cushion, can't run the save or write readings.
select t.as_owner();
set local role authenticated;
select t.assert((select count(*) = 2 from public.tiktok_readings), 'owner reads readings');
select t.assert((select count(*) >= 1 from public.finance_unlinked), 'owner reads unlinked');
insert into public.finance_bills (name, amount_cents, due_day) values ('Rent', 120000, 1), ('Phone', 4500, 22);
update public.finance_bills set amount_cents = 5000 where name = 'Phone';
delete from public.finance_bills where name = 'Rent';
insert into public.finance_settings (cushion_cents) values (50000) on conflict (id) do update set cushion_cents = excluded.cushion_cents;
insert into public.finance_settings (cushion_cents) values (60000) on conflict (id) do update set cushion_cents = excluded.cushion_cents;
select t.assert((select count(*) = 1 and min(cushion_cents) = 60000 from public.finance_settings), 'one cushion, edited in place');
select t.assert((select count(*) = 1 and min(amount_cents) = 5000 from public.finance_bills), 'owner adds, edits and deletes bills');
select t.raises($q$insert into public.finance_bills (name, amount_cents, due_day) values ('Card 4821', 100, 3)$q$, 'finance_bills_name_check', 'no numbers in a bill name');
select t.raises($q$insert into public.finance_bills (name, amount_cents, due_day) values ('Gym', 100, 32)$q$, 'finance_bills_due_day_check', 'a due day is 1 to 31');
select t.raises($q$select public.business_sunday('{}'::jsonb)$q$, 'permission denied', 'the browser role cannot run the save');
select t.raises($q$insert into public.tiktok_readings (post_id, captured_on) select id, '2026-12-07' from public.tiktok_posts$q$, 'permission denied', 'the browser role cannot write readings');
select t.raises($q$insert into public.finance_unlinked (as_of, account) values ('2026-11-16', 'Amex')$q$, 'permission denied', 'the browser role cannot write unlinked');
-- The weekly chat's business read (Finance Sync step 8, Business Review step 1; test/sunday-review.test.ts keeps the three copies equal) runs and carries the readings.
reset role;
select t.assert((select (q.business->'posts'->0->'sundays') is not null from (select json_build_object('businesses', (select json_agg(json_build_object('id', id, 'name', name, 'kind', kind, 'status', status)) from public.businesses), 'entries', (select json_agg(e order by e.day) from (select business_id, day, kind, amount_cents, minutes from public.business_entries where day >= current_date - 56) e), 'posts', (select json_agg(p order by p.posted_on) from (select tp.id, tp.business_id, tp.posted_on, tp.item, tp.hook, tp.cost_cents, tp.minutes, (select json_object_agg(s.age, json_build_object('views', s.views, 'clicks', s.clicks, 'orders', s.orders, 'est_cents', s.est_commission_cents, 'settled_cents', s.settled_commission_cents)) from public.tiktok_snapshots s where s.post_id = tp.id) as numbers, (select json_agg(json_build_object('captured_on', r.captured_on, 'views', r.views, 'clicks', r.clicks, 'orders', r.orders, 'est_cents', r.est_commission_cents, 'settled_cents', r.settled_commission_cents) order by r.captured_on) from public.tiktok_readings r where r.post_id = tp.id) as sundays from public.tiktok_posts tp where tp.posted_on >= current_date - 56) p), 'ideas', (select json_agg(json_build_object('title', i.title, 'status', st.status, 'reason', st.reason, 'since', st.day)) from public.business_ideas i cross join lateral (select status, reason, day from public.business_idea_steps where idea_id = i.id order by day desc, created_at desc limit 1) st), 'last_review', (select json_agg(json_build_object('week', week_start, 'note', body) order by position) from public.business_notes where week_start = (select max(week_start) from public.business_notes))) as business) q), 'the chat''s read query runs and returns Sunday readings');
select t.as_owner(); set local role authenticated;
-- Deleting a post (the owner can) removes its readings with it.
delete from public.tiktok_posts;
reset role;
select t.assert((select count(*) = 0 from public.tiktok_readings), 'a deleted post takes its readings');

-- A signed-in stranger sees none of it.
select set_config('request.jwt.claims', '{"email":"stranger@test","role":"authenticated"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.finance_bills) and (select count(*) = 0 from public.finance_settings) and (select count(*) = 0 from public.finance_unlinked), 'a stranger sees no bills, cushion or unlinked');
reset role;
rollback;
