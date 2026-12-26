-- Finance (ADR-041, Life Dashboard Build session 2): totals only, never transactions (privacy tier 2).
-- Money is integer cents. The numbers come from a Claude chat that reads the owner's linked banks and calls
-- public.finance_sync(payload) through the owner's Supabase connector (the database's own admin role);
-- the dashboard only reads them and edits the monthly limits. Additive: new domain, tables and functions.

-- The spending categories (fixed, so months compare and nothing merchant-like is stored). Widening the list
-- is a later additive migration.
create domain public.finance_category as text check (value in (
  'housing', 'bills', 'groceries', 'dining', 'transport', 'shopping', 'subscriptions',
  'health', 'fitness', 'entertainment', 'travel', 'education', 'gifts', 'other'));

-- Free text a sync may store (notes, the month summary, account labels) must not carry account or card
-- numbers: no run of 5+ digits, no masked numbers ("****1234", "x1234", "ending 1234", "#1234").
create function public.finance_text_ok(t text) returns boolean language sql immutable set search_path = '' as $$
  select t is null or not (t ~ '[0-9]{5,}' or t ~* '(\*|x{2,}|#|ending( in)?|acct|account no\.?)\s*[0-9]{3,}' or t ~* '\mx[0-9]{4}\M');
$$;

-- One row per synced week (Monday to Sunday) or month. A month row from a weekly sync is month-to-date
-- (final = false); the monthly close makes it final, after which weekly syncs can't touch it.
create table public.finance_periods (
  kind text not null check (kind in ('week', 'month')),
  start_day date not null,
  end_day date not null,
  as_of date not null,
  final boolean not null default false,
  income_cents bigint check (income_cents between 0 and 100000000000),
  spend_cents bigint not null check (spend_cents between 0 and 100000000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  summary text check (char_length(summary) <= 1500 and public.finance_text_ok(summary)),
  synced_at timestamptz not null default now(),
  primary key (kind, start_day),
  check (as_of between start_day and end_day),
  check (kind <> 'week' or (extract(isodow from start_day) = 1 and end_day = start_day + 6)),
  check (kind <> 'month' or (extract(day from start_day) = 1 and end_day = (start_day + interval '1 month' - interval '1 day')::date)),
  check (kind = 'month' or (final = false and summary is null))
);

-- Spending by category for a period (a missing category in a final month is zero; in a month-to-date row, nothing yet).
create table public.finance_spend (
  kind text not null,
  start_day date not null,
  category public.finance_category not null,
  amount_cents bigint not null check (amount_cents between 0 and 100000000000),
  primary key (kind, start_day, category),
  foreign key (kind, start_day) references public.finance_periods (kind, start_day) on delete cascade
);

-- Account balances on a sync day (liabilities negative). Labels only ("Discover card"), never numbers.
create table public.finance_balances (
  as_of date not null,
  account text not null check (account ~ '^[A-Za-z][A-Za-z &''./-]{0,39}$'),
  kind text not null check (kind in ('checking', 'savings', 'credit', 'investment', 'loan', 'cash', 'other')),
  balance_cents bigint not null check (balance_cents between -100000000000 and 100000000000),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  synced_at timestamptz not null default now(),
  primary key (as_of, account)
);

-- Monthly limits per category, edited by the owner on Data > Finance (computer only).
create table public.finance_budgets (
  category public.finance_category primary key,
  monthly_limit_cents bigint not null check (monthly_limit_cents between 0 and 100000000000),
  updated_at timestamptz not null default now()
);

-- The sync's coaching notes (reports and flags, never investment, tax or legal advice), per run and period.
create table public.finance_notes (
  run text not null check (run in ('weekly', 'monthly')),
  start_day date not null,
  position smallint not null check (position between 1 and 8),
  body text not null check (char_length(body) between 1 and 400 and public.finance_text_ok(body)),
  written_on date not null,
  created_at timestamptz not null default now(),
  primary key (run, start_day, position)
);

do $$
declare t text;
begin
  foreach t in array array['finance_periods', 'finance_spend', 'finance_balances', 'finance_budgets', 'finance_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;
grant insert, update, delete on public.finance_budgets to authenticated;
create policy owner_insert on public.finance_budgets for insert to authenticated with check ((select public.is_owner()));
create policy owner_update on public.finance_budgets for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy owner_delete on public.finance_budgets for delete to authenticated using ((select public.is_owner()));

-- A whole number of cents from a JSON value, or an error naming the field (never its value).
create function public.finance_cents(v jsonb, what text, allow_negative boolean default false) returns bigint
language plpgsql immutable set search_path = '' as $$
declare n numeric;
begin
  if v is null or jsonb_typeof(v) <> 'number' then raise exception 'finance: % must be a number of cents', what; end if;
  n := (v #>> '{}')::numeric;
  if n <> trunc(n) then raise exception 'finance: % must be whole cents (an integer)', what; end if;
  if (not allow_negative and n < 0) or abs(n) > 100000000000 then raise exception 'finance: % is out of range', what; end if;
  return n::bigint;
end $$;

-- Replaces a period's spending by category from {"groceries": 8423, ...}; returns the total.
create function public.finance_put_spend(p_kind text, p_start date, p_spend jsonb) returns bigint
language plpgsql set search_path = '' as $$
declare k text; v jsonb; total bigint := 0; c bigint;
begin
  if p_spend is null or jsonb_typeof(p_spend) <> 'object' then raise exception 'finance: spend must be an object of category: cents'; end if;
  delete from public.finance_spend where kind = p_kind and start_day = p_start;
  for k, v in select * from jsonb_each(p_spend) loop
    if k not in ('housing', 'bills', 'groceries', 'dining', 'transport', 'shopping', 'subscriptions',
                 'health', 'fitness', 'entertainment', 'travel', 'education', 'gifts', 'other') then
      raise exception 'finance: unknown category "%" (use one of the fixed categories)', left(k, 30);
    end if;
    c := public.finance_cents(v, 'spend.' || k);
    insert into public.finance_spend (kind, start_day, category, amount_cents) values (p_kind, p_start, k, c);
    total := total + c;
  end loop;
  return total;
end $$;

/*
 * The only write path for finance totals. Called by the owner's Claude chat through the Supabase connector:
 *   select public.finance_sync('{ "run": "weekly", "as_of": "2026-12-13", "week": {...}, "month": {...},
 *                                 "balances": [...], "notes": [...] }'::jsonb);
 * Validates everything (fixed fields and categories, integer cents, no account numbers in text), replaces the
 * period's spending and notes (re-running a sync is safe), and returns what it stored. Runs as the caller;
 * only the database's admin role and the service role may execute it (never the browser's signed-in role).
 */
create function public.finance_sync(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  k text; v_run text; v_as_of date; w jsonb; m jsonb; b jsonb; n jsonb;
  w_start date; m_start date; m_end date; m_final boolean; total bigint; income bigint;
  note_start date; pos int := 0; saved_balances int := 0; out jsonb := '{}'::jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'finance: the payload must be a JSON object'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('run', 'as_of', 'week', 'month', 'balances', 'notes') then raise exception 'finance: unknown field "%"', left(k, 30); end if;
  end loop;
  v_run := p->>'run';
  if v_run is null or v_run not in ('weekly', 'monthly') then raise exception 'finance: run must be "weekly" or "monthly"'; end if;
  begin v_as_of := (p->>'as_of')::date; exception when others then raise exception 'finance: as_of must be a YYYY-MM-DD day'; end;
  if v_as_of is null or v_as_of > (now() at time zone 'America/New_York')::date then raise exception 'finance: as_of must be a YYYY-MM-DD day, not in the future'; end if;
  w := p->'week'; m := p->'month';
  if v_run = 'weekly' and w is null then raise exception 'finance: a weekly sync needs "week"'; end if;
  if v_run = 'monthly' and (m is null or w is not null) then raise exception 'finance: a monthly close needs "month" and no "week"'; end if;

  if w is not null then
    if jsonb_typeof(w) <> 'object' then raise exception 'finance: week must be an object'; end if;
    for k in select jsonb_object_keys(w) loop
      if k not in ('start', 'income_cents', 'spend') then raise exception 'finance: unknown field "week.%"', left(k, 30); end if;
    end loop;
    begin w_start := (w->>'start')::date; exception when others then raise exception 'finance: week.start must be a YYYY-MM-DD Monday'; end;
    if w_start is null or extract(isodow from w_start) <> 1 then raise exception 'finance: week.start must be a YYYY-MM-DD Monday'; end if;
    if v_as_of < w_start or v_as_of > w_start + 6 then raise exception 'finance: as_of must fall inside the week'; end if;
    income := case when w ? 'income_cents' then public.finance_cents(w->'income_cents', 'week.income_cents') end;
    insert into public.finance_periods (kind, start_day, end_day, as_of, income_cents, spend_cents)
      values ('week', w_start, w_start + 6, v_as_of, income, 0)
      on conflict (kind, start_day) do update set as_of = excluded.as_of, income_cents = excluded.income_cents, synced_at = now();
    total := public.finance_put_spend('week', w_start, w->'spend');
    update public.finance_periods set spend_cents = total where kind = 'week' and start_day = w_start;
    out := out || jsonb_build_object('week', jsonb_build_object('start', w_start, 'spend_cents', total, 'income_cents', income));
  end if;

  if m is not null then
    if jsonb_typeof(m) <> 'object' then raise exception 'finance: month must be an object'; end if;
    for k in select jsonb_object_keys(m) loop
      if k not in ('month', 'income_cents', 'spend', 'summary') then raise exception 'finance: unknown field "month.%"', left(k, 30); end if;
    end loop;
    if coalesce(m->>'month', '') !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'finance: month.month must be YYYY-MM'; end if;
    m_start := ((m->>'month') || '-01')::date;
    m_end := (m_start + interval '1 month' - interval '1 day')::date;
    m_final := v_run = 'monthly';
    if v_as_of < m_start or (not m_final and v_as_of > m_end) then raise exception 'finance: as_of must fall inside the month (a month-to-date total)'; end if;
    if m_final and v_as_of < m_end then raise exception 'finance: a monthly close is for a finished month (as_of on or after its last day)'; end if;
    if m_final and coalesce(btrim(m->>'summary'), '') = '' then raise exception 'finance: a monthly close needs month.summary'; end if;
    if not m_final and m ? 'summary' then raise exception 'finance: month.summary belongs to the monthly close'; end if;
    if char_length(m->>'summary') > 1500 or not public.finance_text_ok(m->>'summary') then
      raise exception 'finance: month.summary is too long or contains an account or card number';
    end if;
    if not m_final and exists (select 1 from public.finance_periods where kind = 'month' and start_day = m_start and final) then
      raise exception 'finance: % is already closed; a weekly sync can''t change it', m->>'month';
    end if;
    income := case when m ? 'income_cents' then public.finance_cents(m->'income_cents', 'month.income_cents') end;
    if m_final and income is null then raise exception 'finance: a monthly close needs month.income_cents (0 if none)'; end if;
    insert into public.finance_periods (kind, start_day, end_day, as_of, final, income_cents, spend_cents, summary)
      values ('month', m_start, m_end, least(v_as_of, m_end), m_final, income, 0, case when m_final then btrim(m->>'summary') end)
      on conflict (kind, start_day) do update set as_of = excluded.as_of, final = excluded.final, income_cents = excluded.income_cents,
        summary = excluded.summary, synced_at = now();
    total := public.finance_put_spend('month', m_start, m->'spend');
    update public.finance_periods set spend_cents = total where kind = 'month' and start_day = m_start;
    out := out || jsonb_build_object('month', jsonb_build_object('month', m->>'month', 'final', m_final, 'spend_cents', total, 'income_cents', income));
  end if;

  if p ? 'balances' then
    if jsonb_typeof(p->'balances') <> 'array' then raise exception 'finance: balances must be a list'; end if;
    for b in select * from jsonb_array_elements(p->'balances') loop
      if jsonb_typeof(b) <> 'object' then raise exception 'finance: each balance must be an object'; end if;
      for k in select jsonb_object_keys(b) loop
        if k not in ('account', 'kind', 'balance_cents') then raise exception 'finance: unknown field "balances[].%"', left(k, 30); end if;
      end loop;
      if coalesce(b->>'account', '') !~ '^[A-Za-z][A-Za-z &''./-]{0,39}$' then
        raise exception 'finance: an account label must be letters only (e.g. "Discover card"), no numbers, at most 40 characters';
      end if;
      if coalesce(b->>'kind', '') not in ('checking', 'savings', 'credit', 'investment', 'loan', 'cash', 'other') then
        raise exception 'finance: balances[].kind must be checking, savings, credit, investment, loan, cash or other';
      end if;
      insert into public.finance_balances (as_of, account, kind, balance_cents)
        values (v_as_of, b->>'account', b->>'kind', public.finance_cents(b->'balance_cents', 'balances[].balance_cents', true))
        on conflict (as_of, account) do update set kind = excluded.kind, balance_cents = excluded.balance_cents, synced_at = now();
      saved_balances := saved_balances + 1;
    end loop;
    out := out || jsonb_build_object('balances', saved_balances);
  end if;

  note_start := case when v_run = 'weekly' then w_start else m_start end;
  if p ? 'notes' then
    if jsonb_typeof(p->'notes') <> 'array' or jsonb_array_length(p->'notes') > 8 then raise exception 'finance: notes must be a list of at most 8 lines'; end if;
    delete from public.finance_notes where finance_notes.run = v_run and start_day = note_start;
    for n in select * from jsonb_array_elements(p->'notes') loop
      if jsonb_typeof(n) <> 'string' or char_length(btrim(n #>> '{}')) not between 1 and 400 then
        raise exception 'finance: each note must be text of 1 to 400 characters';
      end if;
      if not public.finance_text_ok(n #>> '{}') then raise exception 'finance: a note contains an account or card number'; end if;
      pos := pos + 1;
      insert into public.finance_notes (run, start_day, position, body, written_on) values (v_run, note_start, pos, btrim(n #>> '{}'), v_as_of);
    end loop;
    out := out || jsonb_build_object('notes', pos);
  end if;

  return jsonb_build_object('ok', true, 'run', v_run, 'as_of', v_as_of) || out;
end $$;

revoke all on function public.finance_sync(jsonb) from public, anon, authenticated;
revoke all on function public.finance_put_spend(text, date, jsonb) from public, anon, authenticated;
revoke all on function public.finance_cents(jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.finance_sync(jsonb) to service_role;
grant execute on function public.finance_put_spend(text, date, jsonb) to service_role;
grant execute on function public.finance_cents(jsonb, text, boolean) to service_role;
