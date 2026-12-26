-- submit_analysis stores the exact input it was based on when the caller doesn't pass one.
create or replace function public.submit_analysis(
  p_through date, p_generated_at timestamptz, p_output jsonb, p_model text,
  p_input jsonb default null)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_ins jsonb;
begin
  if p_output is null or jsonb_typeof(p_output) <> 'object' then
    raise exception 'output must be a JSON object';
  end if;
  if coalesce(trim(p_output->>'summary'), '') = '' then
    raise exception 'output.summary is required';
  end if;
  if jsonb_typeof(p_output->'insights') <> 'array' then
    raise exception 'output.insights must be an array';
  end if;
  for v_ins in select * from jsonb_array_elements(p_output->'insights') loop
    if coalesce(v_ins->>'category', '') not in
         ('sleep', 'nutrition', 'training', 'activity', 'vitals', 'body', 'recovery', 'general') then
      raise exception 'insight category invalid: %', v_ins->>'category';
    end if;
    if coalesce(trim(v_ins->>'title'), '') = '' or coalesce(trim(v_ins->>'body'), '') = '' then
      raise exception 'insight needs title and body';
    end if;
    if coalesce(v_ins->>'confidence', '') not in ('low', 'medium', 'high') then
      raise exception 'insight confidence must be low, medium or high';
    end if;
    if jsonb_typeof(v_ins->'evidence') <> 'array' or jsonb_array_length(v_ins->'evidence') = 0 then
      raise exception 'insight "%" needs at least one evidence item', v_ins->>'title';
    end if;
  end loop;

  insert into public.analyses (through_date, trigger, status, input_snapshot, output, model)
  values (p_through, 'scheduled', 'complete',
          coalesce(p_input, public.get_analysis_input(p_through)), p_output, p_model)
  returning id into v_id;

  update public.journal_entries
     set read_by_analysis_id = v_id, read_at = now(), edited_after_read = false
   where updated_at <= p_generated_at
     and ((read_by_analysis_id is null and deleted_at is null) or edited_after_read);

  return v_id;
end;
$$;

revoke execute on function public.submit_analysis(date, timestamptz, jsonb, text, jsonb)
  from public, anon, authenticated;
