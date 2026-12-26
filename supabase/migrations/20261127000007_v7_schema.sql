-- Training Philosophy v7: schema.
-- Pins the doc version behind every analysis, and adds what Parts 4-6 and 8 need:
-- working-set flag, rest, limiter/credit ledger, questions, movement events,
-- action coverage, and the volume change (probe / MRV cut) log.

-- ---------------------------------------------------------------- doc versions
create table public.philosophy_versions (
  version text primary key,
  text text not null,
  hash text not null,
  source_url text,
  created_at timestamptz not null default now()
);

alter table public.analyses add column philosophy_version text references public.philosophy_versions (version);

-- ---------------------------------------------------------------- sets
-- Warmups are logged but never counted (Part 8: WORKING SET). Rest is optional; when it
-- isn't logged, comparability is reported as "rest unchecked", never assumed.
alter table public.workout_sets drop constraint workout_sets_pkey;
alter table public.workout_sets add column is_warmup boolean not null default false;
alter table public.workout_sets add column rest_min numeric check (rest_min >= 0 and rest_min <= 30);
alter table public.workout_sets add primary key (session_id, exercise, is_warmup, set_no);

-- ---------------------------------------------------------------- muscles and actions (Part 3)
create table public.muscles (
  muscle text primary key,
  display_name text not null,
  sort int not null
);

create table public.actions (
  action text primary key,
  muscle text not null references public.muscles (muscle),
  display_name text not null,
  note text,
  optional boolean not null default false,   -- Rule 6: optional/extra per Part 3
  sort int not null
);

-- Which action an exercise loads (Q1: does the resistance oppose that action along its path?)
create table public.exercise_actions (
  exercise text not null,
  action text not null references public.actions (action),
  status text not null default 'provisional' check (status in ('provisional', 'confirmed')),
  source text not null default 'ai',
  note text,
  updated_at timestamptz not null default now(),
  primary key (exercise, action)
);

-- ---------------------------------------------------------------- Part 4 ledger
-- One row per exercise and muscle. Limiter / co-limiter count 1; passengers 0, 0.5 or 0.75.
create table public.exercise_muscle_credits (
  exercise text not null,
  muscle text not null references public.muscles (muscle),
  role text not null check (role in ('limiter', 'co_limiter', 'passenger')),
  credit numeric not null check (credit in (0, 0.5, 0.75, 1)),
  status text not null default 'provisional' check (status in ('provisional', 'confirmed')),
  source text not null default 'ai',
  note text,
  updated_at timestamptz not null default now(),
  primary key (exercise, muscle),
  check ((role in ('limiter', 'co_limiter') and credit = 1) or (role = 'passenger' and credit < 1))
);

create table public.limiter_questions (
  id uuid primary key default gen_random_uuid(),
  exercise text not null,
  muscle text references public.muscles (muscle),
  question text not null,
  status text not null default 'open' check (status in ('open', 'answered', 'dismissed')),
  answer text,
  asked_by_analysis_id uuid references public.analyses (id) on delete set null,
  asked_at timestamptz not null default now(),
  answered_at timestamptz
);
create unique index limiter_questions_open_uniq on public.limiter_questions (exercise, lower(question)) where status = 'open';

-- ---------------------------------------------------------------- movement events (Part 6, Part 8)
-- form_reset / setup_change / range_change restart the baseline AND the grooved count.
-- order_change restarts the baseline only (Part 5 step 2).
create table public.movement_events (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  day_name text,                -- null = applies to the exercise on every day type
  exercise text not null,
  kind text not null check (kind in ('form_reset', 'setup_change', 'range_change', 'order_change')),
  note text,
  created_at timestamptz not null default now()
);
create index movement_events_ex_idx on public.movement_events (exercise, day);

-- ---------------------------------------------------------------- volume change log (Part 5)
create table public.volume_changes (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('probe', 'mrv_cut')),
  muscle text not null references public.muscles (muscle),
  day_name text not null,
  exercise text not null,
  started_on date not null,
  sets_before int not null check (sets_before >= 0),
  sets_after int not null check (sets_after >= 0),
  status text not null default 'active' check (status in ('active', 'kept', 'removed', 'done')),
  outcome text,
  ended_on date,
  recommended_by_analysis_id uuid references public.analyses (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index volume_changes_one_active_probe on public.volume_changes ((true)) where kind = 'probe' and status = 'active';

-- ---------------------------------------------------------------- journal mapping (Part 8 TIME OFF)
create table public.time_off_categories (category text primary key);
insert into public.time_off_categories values ('Sick'), ('Injury/Pain'), ('Travel');

-- ---------------------------------------------------------------- touch triggers
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end; $$;

create trigger exercise_muscle_credits_touch before update on public.exercise_muscle_credits
  for each row execute function public.touch_updated_at();
create trigger exercise_actions_touch before update on public.exercise_actions
  for each row execute function public.touch_updated_at();
