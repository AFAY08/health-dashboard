-- The Sunday review (the owner's brief, Part 5, 2026-12-10, ADR-049). Additive: new tables, a new admin-only
-- function, and finance_sync's body replaced to accept one new optional field ("unlinked"); its signature,
-- grants, rules and messages are unchanged, so a chat using the old prompt keeps working.

-- Bills (name, amount, day of the month it's due) and the cushion: the owner's inputs to "safe to spend this
-- week" on Data > Finance (computer only). Labels only, never account numbers; integer cents.
create table public.finance_bills (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name ~ '^[A-Za-z][A-Za-z &''./-]{0,39}$'),
  amount_cents bigint not null check (amount_cents between 1 and 100000000000),
  due_day smallint not null check (due_day between 1 and 31),
  created_at timestamptz not null default now()
);
create table public.finance_settings (
  id boolean primary key default true check (id),
  cushion_cents bigint not null check (cushion_cents between 0 and 100000000000),
  updated_at timestamptz not null default now()
);
-- Accounts the newest sync couldn't read (written only by finance_sync).
create table public.finance_unlinked (
  as_of date not null,
  account text not null check (account ~ '^[A-Za-z][A-Za-z &''./-]{0,39}$'),
  primary key (as_of, account)
);

-- A TikTok post's numbers as read from the Sunday screenshots, with the day they were captured. Not a 24h or
-- 72h reading (those stay in tiktok_snapshots); a post is judged on them only once it is 3+ days old.
-- Written only by business_sunday; unknown stays null and never overwrites a known value.
create table public.tiktok_readings (
  post_id uuid not null references public.tiktok_posts (id) on delete cascade,
  captured_on date not null,
  views integer check (views >= 0),
  clicks integer check (clicks >= 0),
  orders integer check (orders >= 0),
  est_commission_cents bigint check (est_commission_cents between 0 and 100000000000),
  settled_commission_cents bigint check (settled_commission_cents between 0 and 100000000000),
  updated_at timestamptz not null default now(),
  primary key (post_id, captured_on)
);

do $$
declare t text;
begin
  foreach t in array array['finance_bills', 'finance_settings', 'finance_unlinked', 'tiktok_readings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
  foreach t in array array['finance_bills', 'finance_settings'] loop
    execute format('grant insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check ((select public.is_owner()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;

create or replace function public.finance_sync(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  k text; v_run text; v_as_of date; w jsonb; m jsonb; b jsonb; n jsonb;
  w_start date; m_start date; m_end date; m_final boolean; total bigint; income bigint;
  note_start date; pos int := 0; saved_balances int := 0; out jsonb := '{}'::jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'finance: the payload must be a JSON object'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('run', 'as_of', 'week', 'month', 'balances', 'notes', 'unlinked') then raise exception 'finance: unknown field "%"', left(k, 30); end if;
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

  -- Accounts the chat's bank connector can't read (e.g. a card not linked yet): Data > Finance shows what's
  -- missing instead of a safe-to-spend number. Re-running replaces the day's list; [] clears it.
  if p ? 'unlinked' then
    if jsonb_typeof(p->'unlinked') <> 'array' or jsonb_array_length(p->'unlinked') > 10 then
      raise exception 'finance: unlinked must be a list of at most 10 account labels';
    end if;
    delete from public.finance_unlinked where as_of = v_as_of;
    for b in select * from jsonb_array_elements(p->'unlinked') loop
      if jsonb_typeof(b) <> 'string' or (b #>> '{}') !~ '^[A-Za-z][A-Za-z &''./-]{0,39}$' then
        raise exception 'finance: an unlinked account must be a label of letters only (e.g. "Discover card"), at most 40 characters';
      end if;
      insert into public.finance_unlinked (as_of, account) values (v_as_of, b #>> '{}') on conflict do nothing;
    end loop;
  end if;
  out := out || jsonb_build_object('unlinked', (select coalesce(jsonb_agg(account order by account), '[]'::jsonb) from public.finance_unlinked where as_of = v_as_of));
  return jsonb_build_object('ok', true, 'run', v_run, 'as_of', v_as_of) || out;
end $$;

/*
 * The Sunday screenshots, saved by the owner's Claude chat (the weekly prompt in Finance Sync.md) after the owner
 * confirms the table it read:
 *   select public.business_sunday('{ "business": "TikTok Shop affiliate", "captured_on": "2026-12-13", "minutes": 240,
 *     "posts": [ { "post_id": "<id>" | null, "posted_on": "2026-12-08", "item": "Yellow cardigan", "hook": "...", "link": "https://...",
 *                 "views": 1830, "clicks": 41, "orders": 2, "est_cents": 712, "settled_cents": null } ] }'::jsonb);
 * A post is found by post_id, else by posted_on + item (case-insensitive) in that business, else created. Numbers
 * not on the screenshot are null and never overwrite a known value of the same day. "minutes" (the week's hours on
 * the business, optional) replaces that day's "Sunday review" hours entry. Re-running is safe.
 * Runs only for the database admin and service roles; the browser's signed-in role can't call it.
 */
create function public.business_sunday(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  k text; v_biz uuid; v_day date; r jsonb; v_post uuid; v_posted date; v_item text; n int := 0; made int := 0; v_min int;
  num jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'business_sunday: send one JSON object'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('business', 'captured_on', 'minutes', 'posts') then raise exception 'business_sunday: unknown field "%"', left(k, 30); end if;
  end loop;
  begin v_day := (p->>'captured_on')::date; exception when others then raise exception 'business_sunday: captured_on must be YYYY-MM-DD'; end;
  if v_day is null or v_day > (now() at time zone 'America/New_York')::date then raise exception 'business_sunday: captured_on must be a YYYY-MM-DD day, not in the future'; end if;
  if p ? 'business' then
    select id into v_biz from public.businesses where lower(name) = lower(p->>'business');
    if v_biz is null then raise exception 'business_sunday: no business named "%"', left(p->>'business', 60); end if;
  else
    if (select count(*) from public.businesses where kind = 'tiktok_affiliate') <> 1 then
      raise exception 'business_sunday: name the business ("business": "<its name>")';
    end if;
    select id into v_biz from public.businesses where kind = 'tiktok_affiliate';
  end if;
  if p ? 'minutes' and jsonb_typeof(p->'minutes') <> 'null' then
    if jsonb_typeof(p->'minutes') <> 'number' or (p->>'minutes')::numeric <> trunc((p->>'minutes')::numeric)
       or (p->>'minutes')::numeric not between 1 and 100000 then
      raise exception 'business_sunday: minutes must be a whole number of minutes (1 to 100000)';
    end if;
    v_min := (p->>'minutes')::numeric::int;
    delete from public.business_entries where business_id = v_biz and day = v_day and kind = 'hours' and note = 'Sunday review';
    insert into public.business_entries (business_id, day, kind, minutes, note) values (v_biz, v_day, 'hours', v_min, 'Sunday review');
  end if;
  if jsonb_typeof(p->'posts') is distinct from 'array' or jsonb_array_length(p->'posts') > 60 then
    raise exception 'business_sunday: posts must be a list of at most 60 posts';
  end if;
  for r in select * from jsonb_array_elements(p->'posts') loop
    n := n + 1;
    if jsonb_typeof(r) <> 'object' then raise exception 'business_sunday: post % must be an object', n; end if;
    for k in select jsonb_object_keys(r) loop
      if k not in ('post_id', 'posted_on', 'item', 'hook', 'link', 'views', 'clicks', 'orders', 'est_cents', 'settled_cents') then
        raise exception 'business_sunday: post %: unknown field "%"', n, left(k, 30);
      end if;
    end loop;
    foreach k in array array['views', 'clicks', 'orders', 'est_cents', 'settled_cents'] loop
      num := r->k;
      if num is not null and jsonb_typeof(num) <> 'null' and (jsonb_typeof(num) <> 'number' or (num #>> '{}')::numeric < 0 or (num #>> '{}')::numeric > 2147483647
         or (num #>> '{}')::numeric <> trunc((num #>> '{}')::numeric)) then
        raise exception 'business_sunday: post %: % must be a whole number or null (unknown)', n, k;
      end if;
    end loop;
    v_post := null;
    if r ? 'post_id' and jsonb_typeof(r->'post_id') = 'string' then
      begin v_post := (r->>'post_id')::uuid; exception when others then raise exception 'business_sunday: post %: post_id is not an id', n; end;
      if not exists (select 1 from public.tiktok_posts where id = v_post and business_id = v_biz) then
        raise exception 'business_sunday: post %: no post with that post_id in this business', n;
      end if;
    else
      begin v_posted := (r->>'posted_on')::date; exception when others then raise exception 'business_sunday: post %: posted_on must be YYYY-MM-DD', n; end;
      v_item := btrim(coalesce(r->>'item', ''));
      if v_posted is null or v_item = '' then raise exception 'business_sunday: post %: needs post_id, or posted_on and item', n; end if;
      if v_posted > v_day then raise exception 'business_sunday: post %: posted_on is after captured_on', n; end if;
      select id into v_post from public.tiktok_posts where business_id = v_biz and posted_on = v_posted and lower(item) = lower(left(v_item, 120)) order by created_at limit 1;
      if v_post is null then
        insert into public.tiktok_posts (business_id, posted_on, item, hook, link)
          values (v_biz, v_posted, left(v_item, 120), nullif(left(btrim(coalesce(r->>'hook', '')), 200), ''),
                  case when coalesce(r->>'link', '') ~ '^https://' then left(r->>'link', 300) end)
          returning id into v_post;
        made := made + 1;
      end if;
    end if;
    insert into public.tiktok_readings as t (post_id, captured_on, views, clicks, orders, est_commission_cents, settled_commission_cents)
      values (v_post, v_day, (r->>'views')::numeric::int, (r->>'clicks')::numeric::int, (r->>'orders')::numeric::int,
              (r->>'est_cents')::numeric::bigint, (r->>'settled_cents')::numeric::bigint)
      on conflict (post_id, captured_on) do update set
        views = coalesce(excluded.views, t.views), clicks = coalesce(excluded.clicks, t.clicks), orders = coalesce(excluded.orders, t.orders),
        est_commission_cents = coalesce(excluded.est_commission_cents, t.est_commission_cents),
        settled_commission_cents = coalesce(excluded.settled_commission_cents, t.settled_commission_cents), updated_at = now();
  end loop;
  return jsonb_build_object('ok', true, 'captured_on', v_day, 'posts', n, 'created', made, 'minutes', v_min);
end $$;
revoke all on function public.business_sunday(jsonb) from public, anon, authenticated;
grant execute on function public.business_sunday(jsonb) to service_role;
