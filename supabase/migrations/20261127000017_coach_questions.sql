-- Free-form questions from the coach to the lifter ("How did the different-gym session feel?",
-- "Was Tuesday's short sleep travel?"). Answered in the dashboard's morning check-in (Today);
-- open questions and the last 30 days of answers go back into the coach's input.
create table public.coach_questions (
  id uuid primary key default gen_random_uuid(),
  analysis_id uuid references public.analyses (id) on delete set null,
  asked_on date not null,
  domain text not null default 'general'
    check (domain in ('training', 'recovery', 'sleep', 'nutrition', 'activity', 'body', 'life', 'general')),
  question text not null check (length(question) between 3 and 400),
  why text check (why is null or length(why) <= 400),
  status text not null default 'open' check (status in ('open', 'answered', 'dismissed')),
  answer text check (answer is null or length(answer) <= 2000),
  asked_at timestamptz not null default now(),
  answered_at timestamptz
);
create unique index coach_questions_open_uniq on public.coach_questions (lower(question)) where status = 'open';

alter table public.coach_questions enable row level security;
revoke all on public.coach_questions from anon, authenticated;
create policy owner_read on public.coach_questions for select to authenticated using ((select public.is_owner()));
create policy owner_update on public.coach_questions for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
grant select on public.coach_questions to authenticated;
grant update (status, answer, answered_at) on public.coach_questions to authenticated;

create or replace function public.submit_coach_analysis(p_through date, p_generated_at timestamptz, p_output jsonb, p_model text,
  p_philosophy_version text, p_proposals jsonb, p_coach jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_c jsonb;
  v_n int := 0;
begin
  v_id := public.submit_analysis(p_through, p_generated_at, p_output, p_model, p_philosophy_version, p_proposals);
  if p_coach is null or jsonb_typeof(p_coach) <> 'object' then
    return v_id;
  end if;

  if coalesce(trim(p_coach->>'memory_md'), '') <> '' then
    insert into public.coach_memory (analysis_id, content) values (v_id, p_coach->>'memory_md');
  end if;

  if coalesce(trim(p_coach->>'weekly_review_md'), '') <> '' then
    insert into public.coach_reviews (week_start, analysis_id, content)
    values (date_trunc('week', p_through)::date, v_id, p_coach->>'weekly_review_md')
    on conflict (week_start) do update set analysis_id = excluded.analysis_id, content = excluded.content, created_at = now();
  end if;

  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'commitment_updates', '[]'::jsonb)) loop
    if coalesce(v_c->>'status', '') not in ('done', 'missed', 'dropped', 'skipped', 'open') then
      raise exception 'commitment update: status must be done, missed, skipped, dropped or open';
    end if;
    update public.coach_commitments
       set outcome = coalesce(nullif(v_c->>'outcome', ''), outcome),
           status = case when status = 'open' then v_c->>'status' else status end,
           status_source = case when status = 'open' and v_c->>'status' <> 'open' then 'coach' else status_source end,
           status_at = case when status = 'open' and v_c->>'status' <> 'open' then now() else status_at end
     where id = (v_c->>'id')::uuid;
    if not found then
      raise exception 'commitment update: unknown id %', v_c->>'id';
    end if;
  end loop;

  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'commitments', '[]'::jsonb)) loop
    v_n := v_n + 1;
    if v_n > 3 then
      raise exception 'at most 3 new commitments per run';
    end if;
    if (v_c->>'check_on')::date < p_through then
      raise exception 'commitment check_on must be on or after through_date';
    end if;
    insert into public.coach_commitments (analysis_id, created_on, domain, area_id, text, target, check_on)
    values (v_id, p_through + 1, v_c->>'domain', nullif(v_c->>'area_id', '')::uuid,
            v_c->>'text', v_c->>'target', (v_c->>'check_on')::date);
  end loop;

  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'actions', '[]'::jsonb)) loop
    perform public.apply_coach_action(v_id, v_c);
  end loop;

  -- Questions for the lifter (at most 3 per run; an identical open question is not asked twice).
  v_n := 0;
  for v_c in select * from jsonb_array_elements(coalesce(p_coach->'questions', '[]'::jsonb)) loop
    v_n := v_n + 1;
    if v_n > 3 then
      raise exception 'at most 3 questions per run';
    end if;
    insert into public.coach_questions (analysis_id, asked_on, domain, question, why)
    values (v_id, p_through + 1, coalesce(nullif(v_c->>'domain', ''), 'general'), trim(v_c->>'question'), nullif(trim(coalesce(v_c->>'why', '')), ''))
    on conflict do nothing;
  end loop;

  return v_id;
end;
$$;
