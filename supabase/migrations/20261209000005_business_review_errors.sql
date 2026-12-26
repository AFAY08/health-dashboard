-- The weekly business review (ADR-044), clearer errors for the chat that runs it (life coach improvement pass,
-- 2026-12-09): a wrong week names the Monday to send (the Monday on or before as_of), and a bad note says
-- which one. Same signature, same rules, same grants; the old messages' words are kept. Additive (replaces
-- the body only).

create or replace function public.business_review(p jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_week date; v_as_of date; v_monday date; n jsonb; pos int := 0;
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
  v_monday := v_as_of - (extract(isodow from v_as_of)::int - 1);
  if extract(isodow from v_week) <> 1 then
    raise exception 'business_review: week must be a Monday; for as_of % send week % (the Monday on or before it)', v_as_of, v_monday;
  end if;
  if v_as_of < v_week or v_as_of > v_week + 6 then
    raise exception 'business_review: as_of must fall in that week; for as_of % send week % (the Monday on or before it)', v_as_of, v_monday;
  end if;
  if v_as_of > (now() at time zone 'America/New_York')::date then raise exception 'business_review: as_of is in the future'; end if;
  if jsonb_typeof(p -> 'notes') <> 'array' or jsonb_array_length(p -> 'notes') not between 1 and 6 then
    raise exception 'business_review: notes must be a list of 1 to 6 lines';
  end if;
  delete from public.business_notes where week_start = v_week;
  for n in select * from jsonb_array_elements(p -> 'notes') loop
    pos := pos + 1;
    if jsonb_typeof(n) <> 'string' or char_length(btrim(n #>> '{}')) not between 1 and 400 then
      raise exception 'business_review: note % must be text of 1 to 400 characters (it has %)', pos,
        case when jsonb_typeof(n) = 'string' then char_length(btrim(n #>> '{}'))::text || ' characters' else 'no text' end;
    end if;
    if not public.finance_text_ok(n #>> '{}') then raise exception 'business_review: note % contains an account or card number', pos; end if;
    insert into public.business_notes (week_start, position, body, written_on) values (v_week, pos, btrim(n #>> '{}'), v_as_of);
  end loop;
  return jsonb_build_object('ok', true, 'week', v_week, 'notes', pos);
end $$;
revoke all on function public.business_review(jsonb) from public, anon, authenticated;
grant execute on function public.business_review(jsonb) to service_role;
