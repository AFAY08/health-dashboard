-- Row-level security. Single owner (app_config.owner_email). The server uses the secret key.

create or replace function public.is_owner()
returns boolean
language sql stable
security definer
set search_path = ''
as $$
  select coalesce(
    (auth.jwt() ->> 'email') = (select value from public.app_config where key = 'owner_email'),
    false);
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'app_config', 'raw_files', 'ingest_runs', 'ingest_cursors', 'metric_catalog', 'daily_metrics',
    'sleep_sessions', 'day_coverage', 'day_overrides', 'exercise_catalog', 'program_versions',
    'workout_sessions', 'workout_sets', 'journal_entries', 'analyses']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;

  -- owner can read everything the dashboard shows
  foreach t in array array[
    'raw_files', 'ingest_runs', 'metric_catalog', 'daily_metrics', 'sleep_sessions', 'day_coverage',
    'day_overrides', 'exercise_catalog', 'program_versions', 'workout_sessions', 'workout_sets',
    'journal_entries', 'analyses']
  loop
    execute format(
      'create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;

-- dashboard writes: notes and day overrides only
create policy owner_insert on public.journal_entries for insert to authenticated
  with check ((select public.is_owner()));
create policy owner_update on public.journal_entries for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));

create policy owner_insert on public.day_overrides for insert to authenticated
  with check ((select public.is_owner()));
create policy owner_update on public.day_overrides for update to authenticated
  using ((select public.is_owner())) with check ((select public.is_owner()));
create policy owner_delete on public.day_overrides for delete to authenticated
  using ((select public.is_owner()));

-- column-level: the dashboard cannot set read markers on notes
revoke insert, update, delete on public.journal_entries from authenticated;
grant insert (id, day, category, text, minutes, distance_mi) on public.journal_entries to authenticated;
grant update (day, category, text, minutes, distance_mi, deleted_at) on public.journal_entries to authenticated;

-- authenticated users never write pipeline tables directly
do $$
declare t text;
begin
  foreach t in array array[
    'app_config', 'raw_files', 'ingest_runs', 'ingest_cursors', 'metric_catalog', 'daily_metrics',
    'sleep_sessions', 'day_coverage', 'exercise_catalog', 'program_versions', 'workout_sessions',
    'workout_sets', 'analyses']
  loop
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
  end loop;
end $$;
revoke all on public.app_config from authenticated;
revoke all on public.ingest_cursors from authenticated;

-- views: readable by the owner through the underlying table policies (security_invoker)
revoke all on public.day_status, public.metrics_counted, public.workout_set_metrics,
  public.exercise_session_summary from anon;

-- functions: pipeline and analysis functions are server-only
revoke execute on function
  public.register_raw_file(text, text, text, text, timestamptz, jsonb),
  public.claim_raw_files(int),
  public.mark_raw_file(uuid, text, text),
  public.apply_health_day(uuid, date, timestamptz, jsonb, jsonb, jsonb),
  public.apply_workout_session(uuid, timestamptz, jsonb, jsonb),
  public.apply_program_version(uuid, jsonb, jsonb),
  public.get_analysis_input(date),
  public.submit_analysis(date, timestamptz, jsonb, text, jsonb)
from public, anon, authenticated;

revoke execute on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;
revoke execute on function public.local_today() from public, anon;
grant execute on function public.local_today() to authenticated;
revoke execute on function public.journal_entries_touch() from public, anon, authenticated;
