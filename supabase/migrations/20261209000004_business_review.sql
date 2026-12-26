-- The weekly business review (ADR-044): coaching notes for Data > Business, written by the owner's Sunday
-- finance chat (or an on-demand chat) through business_review(jsonb), never by a scheduled task. Additive.

create table public.business_notes (
  week_start date not null check (extract(isodow from week_start) = 1),
  position smallint not null check (position between 1 and 6),
  body text not null check (char_length(body) between 1 and 400 and public.finance_text_ok(body)),
  written_on date not null,
  created_at timestamptz not null default now(),
  primary key (week_start, position)
);
alter table public.business_notes enable row level security;
revoke all on public.business_notes from anon;
revoke insert, update, delete, truncate on public.business_notes from authenticated;
grant select on public.business_notes to authenticated;
create policy owner_read on public.business_notes for select to authenticated using ((select public.is_owner()));

-- Saves a week's review: { "week": "<Monday>", "as_of": "<day>", "notes": ["...", ...] } (1 to 6 notes of
-- at most 400 characters, no account numbers). Replaces that week's notes; re-running is safe. Runs as the
-- caller; executable only by the admin and service roles (the owner's Supabase connector), never the browser.
create function public.business_review(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_week date; v_as_of date; n jsonb; pos int := 0;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'business_review: send one JSON object'; end if;
  if exists (select 1 from jsonb_object_keys(p) k where k not in ('week', 'as_of', 'notes')) then
    raise exception 'business_review: only week, as_of and notes are allowed';
  end if;
  begin
    v_week := (p ->> 'week')::date; v_as_of := (p ->> 'as_of')::date;
  exception when others then raise exception 'business_review: week and as_of must be YYYY-MM-DD';
  end;
  if v_week is null or v_as_of is null then raise exception 'business_review: week and as_of are required'; end if;
  if extract(isodow from v_week) <> 1 then raise exception 'business_review: week must be a Monday'; end if;
  if v_as_of < v_week or v_as_of > v_week + 6 then raise exception 'business_review: as_of must fall in that week'; end if;
  if v_as_of > (now() at time zone 'America/New_York')::date then raise exception 'business_review: as_of is in the future'; end if;
  if jsonb_typeof(p -> 'notes') <> 'array' or jsonb_array_length(p -> 'notes') not between 1 and 6 then
    raise exception 'business_review: notes must be a list of 1 to 6 lines';
  end if;
  delete from public.business_notes where week_start = v_week;
  for n in select * from jsonb_array_elements(p -> 'notes') loop
    if jsonb_typeof(n) <> 'string' or char_length(btrim(n #>> '{}')) not between 1 and 400 then
      raise exception 'business_review: each note must be text of 1 to 400 characters';
    end if;
    if not public.finance_text_ok(n #>> '{}') then raise exception 'business_review: a note contains an account or card number'; end if;
    pos := pos + 1;
    insert into public.business_notes (week_start, position, body, written_on) values (v_week, pos, btrim(n #>> '{}'), v_as_of);
  end loop;
  return jsonb_build_object('ok', true, 'week', v_week, 'notes', pos);
end $$;
revoke all on function public.business_review(jsonb) from public, anon, authenticated;
grant execute on function public.business_review(jsonb) to service_role;
