-- Skipped exercises (Log > Workout "Skip"). A skip is a deliberate "not today" with an optional
-- reason, so the coach can tell a skipped lift from a forgotten one. No sets are stored for it;
-- v7 already reads the missing exercise as it reads a sheet session without it (the lifts after it
-- move up in order, which v7 treats as an order change for that session).

create table public.workout_skips (
  session_id uuid not null references public.workout_sessions (session_id) on delete cascade,
  exercise text not null,
  reason text check (reason is null or length(reason) <= 300),
  created_at timestamptz not null default now(),
  primary key (session_id, exercise)
);
alter table public.workout_skips enable row level security;
revoke all on public.workout_skips from anon, authenticated;
create policy owner_read on public.workout_skips for select to authenticated using ((select public.is_owner()));
grant select on public.workout_skips to authenticated;

-- Skip an exercise in a dashboard session. Refused while it has sets (delete them first).
create function public.workout_skip_exercise(p_session uuid, p_exercise text, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  if public.program_entry(s.program_version, s.day_name, p_exercise) is null then
    raise exception '% is not on % in this session''s program', p_exercise, s.day_name;
  end if;
  if exists (select 1 from public.workout_sets where session_id = p_session and exercise = p_exercise) then
    raise exception '% has sets logged. Delete them first to mark it skipped', p_exercise;
  end if;
  insert into public.workout_skips (session_id, exercise, reason)
  values (p_session, p_exercise, nullif(trim(coalesce(p_reason, '')), ''))
  on conflict (session_id, exercise) do update set reason = excluded.reason;
  update public.workout_sessions set source_modified_time = now() where session_id = p_session;
end;
$$;

create function public.workout_unskip_exercise(p_session uuid, p_exercise text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.workout_sessions := public.workout_own_session(p_session);
begin
  delete from public.workout_skips where session_id = s.session_id and exercise = p_exercise;
end;
$$;

-- Saving a set on a skipped exercise means it was done after all: the skip goes.
create function public.workout_sets_clear_skip()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.workout_skips where session_id = new.session_id and exercise = new.exercise;
  return new;
end;
$$;
create trigger workout_sets_clear_skip after insert on public.workout_sets
  for each row execute function public.workout_sets_clear_skip();

revoke execute on function public.workout_sets_clear_skip() from public, anon, authenticated;
revoke execute on function public.workout_skip_exercise(uuid, text, text), public.workout_unskip_exercise(uuid, text) from public, anon;
grant execute on function public.workout_skip_exercise(uuid, text, text), public.workout_unskip_exercise(uuid, text) to authenticated;
