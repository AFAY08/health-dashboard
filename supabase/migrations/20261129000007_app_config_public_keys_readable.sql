-- The training functions (v7_*, day_one(), v7_program_as_of...) run as the signed-in owner (SECURITY
-- INVOKER) and read app_config.timezone / app_config.day_one. The table was revoked from authenticated
-- (RLS, no policy), so every one of them failed with "permission denied for table app_config" on the
-- dashboard (the coach loader used to swallow it, so pages just showed less). Let authenticated read
-- exactly those two keys; owner_email stays unreadable (is_owner() is SECURITY DEFINER). Applied live
-- 2026-11-29 as app_config_public_keys_readable.
grant select on public.app_config to authenticated;
create policy app_config_readable_keys on public.app_config for select to authenticated
  using (key in ('timezone', 'day_one'));
