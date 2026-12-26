-- Finance (ADR-041): the chat's write path public.finance_sync, the owner's reads and budget edits.
-- The sync runs as the database admin (the Supabase connector); the browser's signed-in role can read the
-- totals and edit monthly limits, never call the sync or write totals. Bad payloads are refused whole.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
-- A weekly sync: the week (Monday start), month-to-date, balances, notes. Then the same sync again (idempotent).
select public.finance_sync($j${
  "run": "weekly", "as_of": "2026-11-15",
  "week": { "start": "2026-11-09", "income_cents": 120000, "spend": { "groceries": 8423, "dining": 4610, "subscriptions": 1599 } },
  "month": { "month": "2026-11", "income_cents": 240000, "spend": { "groceries": 21000, "dining": 9800, "subscriptions": 1599, "housing": 90000 } },
  "balances": [ { "account": "Chase checking", "kind": "checking", "balance_cents": 412300 },
                { "account": "Discover card", "kind": "credit", "balance_cents": -45210 } ],
  "notes": [ "Dining is at 82% of its limit with 15 days left.", "Groceries are under the usual pace." ]
}$j$::jsonb);
select public.finance_sync($j${
  "run": "weekly", "as_of": "2026-11-15",
  "week": { "start": "2026-11-09", "income_cents": 120000, "spend": { "groceries": 8423, "dining": 4610, "subscriptions": 1599 } },
  "month": { "month": "2026-11", "income_cents": 240000, "spend": { "groceries": 21000, "dining": 9800, "subscriptions": 1599, "housing": 90000 } },
  "notes": [ "Dining is at 82% of its limit with 15 days left." ]
}$j$::jsonb);
select t.assert((select spend_cents = 14632 and income_cents = 120000 from public.finance_periods where kind = 'week' and start_day = '2026-11-09'), 'week total is the sum of its categories');
select t.assert((select count(*) = 3 from public.finance_spend where kind = 'week'), 're-running a sync replaces, never doubles');
select t.assert((select count(*) = 1 from public.finance_notes where run = 'weekly' and start_day = '2026-11-09'), 'notes are replaced per run');
select t.assert((select not final and spend_cents = 122399 from public.finance_periods where kind = 'month' and start_day = '2026-11-01'), 'month-to-date is not final');
select t.assert((select count(*) = 2 from public.finance_balances), 'balances stored by label');

-- The monthly close finalises the month; a weekly sync can't change it afterwards.
select public.finance_sync($j${
  "run": "monthly", "as_of": "2026-11-30",
  "month": { "month": "2026-11", "income_cents": 480000, "spend": { "groceries": 41000, "dining": 18800, "housing": 180000, "other": 2500 },
             "summary": "Spent $2,423 of $4,800 in; saved 50%. Dining ran over its limit by $88." },
  "balances": [ { "account": "Chase checking", "kind": "checking", "balance_cents": 501000 } ],
  "notes": [ "Dining was over its limit." ]
}$j$::jsonb);
select t.assert((select final and summary like 'Spent%' and spend_cents = 242300 from public.finance_periods where kind = 'month' and start_day = '2026-11-01'), 'the monthly close is final');
select t.assert((select count(*) = 0 from public.finance_spend where kind = 'month' and start_day = '2026-11-01' and category = 'subscriptions'), 'the close replaces month-to-date categories');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-29","week":{"start":"2026-11-23","spend":{}},"month":{"month":"2026-11","spend":{}}}'::jsonb)$q$,
  'already closed', 'a weekly sync cannot reopen a closed month');

-- Refused whole: nothing raw, nothing merchant-like, no fractions, no account numbers, no future.
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{}},"transactions":[]}'::jsonb)$q$, 'unknown field "transactions"', 'no extra fields (no transactions)');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{"Starbucks":500}}}'::jsonb)$q$, 'unknown category', 'only the fixed categories');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{"dining":12.5}}}'::jsonb)$q$, 'whole cents', 'integer cents only');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{"dining":-5}}}'::jsonb)$q$, 'out of range', 'no negative spending');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-10","spend":{}}}'::jsonb)$q$, 'Monday', 'a week starts on Monday');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{}},"notes":["Card ending 4821 was charged twice"]}'::jsonb)$q$, 'account or card number', 'no card numbers in notes');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2026-11-15","week":{"start":"2026-11-09","spend":{}},"balances":[{"account":"Chase 4821","kind":"checking","balance_cents":1}]}'::jsonb)$q$, 'letters only', 'no numbers in account labels');
select t.raises($q$select public.finance_sync('{"run":"monthly","as_of":"2026-10-20","month":{"month":"2026-10","income_cents":0,"spend":{},"summary":"x"}}'::jsonb)$q$, 'finished month', 'a close waits for the month to end');
select t.raises($q$select public.finance_sync('{"run":"monthly","as_of":"2026-10-31","month":{"month":"2026-10","income_cents":0,"spend":{}}}'::jsonb)$q$, 'needs month.summary', 'a close needs its summary');
select t.raises($q$select public.finance_sync('{"run":"weekly","as_of":"2999-01-05","week":{"start":"2999-01-05","spend":{}}}'::jsonb)$q$, 'not in the future', 'no future days');
select t.assert((select count(*) = 0 from public.finance_periods where kind = 'week' and start_day = '2026-11-10'), 'a refused sync stores nothing');

-- The owner (browser role): reads every finance table, edits limits, can't write totals or run the sync.
select t.as_owner();
set local role authenticated;
select t.assert((select count(*) = 2 from public.finance_periods), 'owner reads periods');
select t.assert((select count(*) > 0 from public.finance_spend), 'owner reads spending');
select t.assert((select count(*) > 0 from public.finance_balances), 'owner reads balances');
select t.assert((select count(*) > 0 from public.finance_notes), 'owner reads notes');
insert into public.finance_budgets (category, monthly_limit_cents) values ('dining', 15000);
update public.finance_budgets set monthly_limit_cents = 18000 where category = 'dining';
select t.assert((select monthly_limit_cents = 18000 from public.finance_budgets where category = 'dining'), 'owner edits a monthly limit');
delete from public.finance_budgets where category = 'dining';
select t.raises($q$insert into public.finance_budgets (category, monthly_limit_cents) values ('coffee', 100)$q$, 'finance_category', 'limits only for the fixed categories');
select t.raises($q$select public.finance_sync('{}'::jsonb)$q$, 'permission denied', 'the browser role cannot run the sync');
select t.raises($q$insert into public.finance_spend (kind, start_day, category, amount_cents) values ('week', '2026-11-09', 'travel', 1)$q$, 'permission denied', 'the browser role cannot write totals');
reset role;

-- A signed-in stranger reads nothing.
select set_config('request.jwt.claims', '{"email":"stranger@test","role":"authenticated"}', true);
set local role authenticated;
select t.assert((select count(*) = 0 from public.finance_periods) and (select count(*) = 0 from public.finance_balances), 'a stranger sees no finance rows');
reset role;
rollback;
