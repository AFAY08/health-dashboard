-- Access contract: everything the DASHBOARD reads or calls works as the signed-in owner (role
-- authenticated + RLS), because the dashboard never uses the admin key. A table or function that
-- the owner can't reach fails silently or crashes a page (this is how `app_config` broke the home
-- page on 2026-11-29). test/db-contract.test.ts keeps these lists equal to what src/ actually uses:
-- adding `.from("x")` or `.rpc("f")` anywhere in src forces you to put x/f in one of the lists below.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select t.as_owner();
set local role authenticated;

do $$
declare
  n text; bad text := '';
  -- @ownerTables
  owner_tables text[] := array['actions','analyses','app_config','area_checkins','body_measures','calendar_keys','coach_actions','coach_calls','coach_changes','coach_commitments','coach_flag_known','coach_flag_log','coach_flag_reviews','coach_goals','coach_habit_offers','coach_memory','coach_notices','coach_questions','coach_reviews','coach_target_reviews','daily_metrics','data_corrections','data_flags','day_coverage','day_overrides','day_status','exercise_actions','exercise_catalog','exercise_muscle_credits','exercise_session_summary','ingest_runs','journal_entries','life_areas','lift_goals','limiter_questions','metric_catalog','metrics_counted','movement_events','muscles','profile','program_versions','push_subscriptions','raw_files','sleep_sessions','vault_keys','volume_changes','workout_sessions','workout_set_metrics','workout_sets','workout_skips','workout_swap_sets'];
  -- @adminOnlyTables
  admin_only_tables text[] := array['ingest_cursors'];
  -- @ownerRpcs
  owner_rpcs text[] := array['exercise_carry_credits','exercise_save_notes','exercise_set_home_differs','gym_set','gym_state','is_owner','program_save','v7_coverage','v7_global','v7_movement_status','v7_muscles','v7_program_as_of','v7_stall_cards','workout_delete_session','workout_delete_set','workout_drop_set','workout_finish','workout_save_set','workout_save_tries','workout_set_gym','workout_set_order','workout_skip_exercise','workout_start','workout_unskip_exercise','workout_update_session'];
  -- @adminOnlyRpcs
  admin_only_rpcs text[] := array['apply_health_day','claim_raw_files','coach_days','coach_rollups','ensure_philosophy','get_analysis_input','mark_raw_file','register_raw_file'];
begin
  foreach n in array owner_tables loop
    begin execute format('select 1 from public.%I limit 0', n);
    exception when others then bad := bad || format('table %s: %s; ', n, sqlerrm); end;
  end loop;
  foreach n in array owner_rpcs loop
    if not exists (select 1 from pg_proc p where p.proname = n and p.pronamespace = 'public'::regnamespace
                    and has_function_privilege('authenticated', p.oid, 'execute')) then
      bad := bad || format('function %s is not executable by the owner role; ', n);
    end if;
  end loop;
  -- Admin-only means the owner role must NOT get at them (the secret key does).
  foreach n in array admin_only_rpcs loop
    if exists (select 1 from pg_proc p where p.proname = n and p.pronamespace = 'public'::regnamespace
                and has_function_privilege('authenticated', p.oid, 'execute')) then
      bad := bad || format('function %s is admin-only but the owner role can run it; ', n);
    end if;
  end loop;
  if bad <> '' then raise exception 'owner access broken: %', bad; end if;
  raise notice 'ok: owner reads % tables and runs % functions; admin-only stays admin-only', cardinality(owner_tables), cardinality(owner_rpcs);
end $$;
rollback;
