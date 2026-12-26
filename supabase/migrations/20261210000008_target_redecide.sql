-- Refine brief Part 4 (ADR-055): a lowered or dropped target can be re-offered 28 days after the decision.
-- coach_target_reviews is keyed on (target, value), so a second decision on the same value collided with the
-- first and was dropped, and the re-offer came back every morning. This records the new decision on the old
-- row, only when that row is no longer final (not Keep, 28+ days old). Direct edits stay refused. Additive.
create or replace function public.coach_target_redecide(p_target text, p_value text, p_choice text, p_new_value text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not public.is_owner() then raise exception 'not authorized'; end if;
  if p_choice not in ('lower', 'drop', 'keep') then raise exception 'bad choice'; end if;
  update public.coach_target_reviews
     set choice = p_choice, new_value = p_new_value, decided_on = (now() at time zone 'America/New_York')::date
   where target = p_target and value = p_value and choice <> 'keep'
     and decided_on <= (now() at time zone 'America/New_York')::date - 28;
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke all on function public.coach_target_redecide(text, text, text, text) from public, anon;
grant execute on function public.coach_target_redecide(text, text, text, text) to authenticated;
