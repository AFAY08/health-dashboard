-- Every SECURITY DEFINER function a signed-in user can call must refuse anyone but the owner.
-- Sign-in is by email, so "signed in" is not "the owner": a stranger with an account must get
-- "not authorized" from each one, whatever arguments it is given (all nulls here). The only
-- exceptions are read-only helpers that return nothing private (listed in `harmless`).
-- A new definer function exposed to `authenticated` fails this test until it checks is_owner().
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
select set_config('request.jwt.claims', '{"email":"stranger@test","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
  f record; bad text := ''; n int := 0;
  harmless text[] := array['is_owner', 'local_today'];
begin
  for f in
    select p.oid, p.proname, p.pronargs,
           (select string_agg('null::' || format_type(t, null), ', ' order by o)
              from unnest(p.proargtypes) with ordinality a(t, o)) as args
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prosecdef
       and has_function_privilege('authenticated', p.oid, 'execute')
       and p.proname <> all (harmless)
  loop
    n := n + 1;
    begin
      execute format('select public.%I(%s)', f.proname, coalesce(f.args, ''));
      bad := bad || format('%s ran for a stranger; ', f.proname);
    exception when others then
      if position('not authorized' in sqlerrm) = 0 then
        bad := bad || format('%s: expected "not authorized", got "%s"; ', f.proname, sqlerrm);
      end if;
    end;
  end loop;
  if bad <> '' then raise exception 'FAIL: %', bad; end if;
  if n < 10 then raise exception 'FAIL: only % definer functions found; the query is wrong', n; end if;
  raise notice 'ok: % owner-only functions refuse a signed-in stranger', n;
end $$;
rollback;
