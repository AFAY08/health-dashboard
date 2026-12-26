-- Refine 2, Part 3 leftover (ADR-063): Swap. When a machine is taken the lifter swaps an exercise for
-- another one for this session. The original is marked skipped ("Swapped for <substitute>", the existing
-- workout_skips row) and the substitute's sets live here, in their own table, so no v7 view, rollup or
-- Try number ever counts them for the original lift (v7 reads only workout_sets). Additive.
create table if not exists public.workout_swap_sets (
  session_id uuid not null references public.workout_sessions (session_id) on delete cascade,
  original text not null,
  substitute text not null check (length(trim(substitute)) between 1 and 60),
  set_no int not null check (set_no between 1 and 20),
  weight numeric not null check (weight >= 0 and weight <= 2000),
  reps int not null check (reps between 0 and 100),
  rir numeric check (rir is null or (rir >= 0 and rir <= 5 and rir * 2 = trunc(rir * 2))),
  created_at timestamptz not null default now(),
  primary key (session_id, original, set_no),
  check (lower(trim(substitute)) <> lower(trim(original)))
);
alter table public.workout_swap_sets enable row level security;
revoke all on public.workout_swap_sets from anon, authenticated;
grant select, insert, update, delete on public.workout_swap_sets to authenticated;
drop policy if exists owner_read on public.workout_swap_sets;
create policy owner_read on public.workout_swap_sets for select to authenticated using ((select public.is_owner()));
drop policy if exists owner_insert on public.workout_swap_sets;
create policy owner_insert on public.workout_swap_sets for insert to authenticated with check ((select public.is_owner()));
drop policy if exists owner_update on public.workout_swap_sets;
create policy owner_update on public.workout_swap_sets for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
drop policy if exists owner_delete on public.workout_swap_sets;
create policy owner_delete on public.workout_swap_sets for delete to authenticated using ((select public.is_owner()));
