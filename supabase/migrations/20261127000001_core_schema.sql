-- Core schema: config, ingest bookkeeping, health, training, notes, analysis.

create table public.app_config (
  key text primary key,
  value text not null
);

insert into public.app_config (key, value) values
  ('timezone', 'America/New_York'),
  ('owner_email', 'CHANGE_ME');

create or replace function public.local_today()
returns date
language sql stable
security definer
set search_path = ''
as $$
  select (now() at time zone coalesce(
    (select value from public.app_config where key = 'timezone'), 'America/New_York'))::date;
$$;

-- ---------------------------------------------------------------- ingest
create table public.raw_files (
  id uuid primary key default gen_random_uuid(),
  drive_file_id text not null,
  md5 text not null,
  name text not null,
  kind text not null check (kind in ('health', 'session', 'program')),
  modified_time timestamptz not null,
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'ingested', 'superseded', 'failed', 'quarantined')),
  attempts int not null default 0,
  error text,
  warnings jsonb not null default '[]'::jsonb,
  claimed_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (drive_file_id, md5)
);
create index raw_files_status_idx on public.raw_files (status, modified_time);

create table public.ingest_runs (
  id uuid primary key default gen_random_uuid(),
  trigger text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  files_seen int not null default 0,
  files_new int not null default 0,
  files_ingested int not null default 0,
  files_skipped int not null default 0,
  files_failed int not null default 0,
  files_quarantined int not null default 0,
  error text
);

create table public.ingest_cursors (
  folder_id text primary key,
  last_modified_time timestamptz not null
);

-- ---------------------------------------------------------------- health
create table public.metric_catalog (
  metric text primary key,
  display_name text not null,
  category text not null
    check (category in ('nutrition', 'activity', 'vitals', 'body', 'sleep', 'other', 'unknown')),
  expected_unit text,
  min_value numeric,
  max_value numeric,
  key_metric boolean not null default false,
  is_known boolean not null default true
);

create table public.daily_metrics (
  day date not null,
  metric text not null references public.metric_catalog (metric),
  value numeric not null,
  unit text,
  source text,
  is_outlier boolean not null default false,
  raw_file_id uuid not null references public.raw_files (id),
  primary key (day, metric)
);
create index daily_metrics_metric_day_idx on public.daily_metrics (metric, day);

create table public.sleep_sessions (
  day date primary key,
  in_bed_start timestamptz,
  in_bed_end timestamptz,
  sleep_start timestamptz,
  sleep_end timestamptz,
  core_hr numeric,
  deep_hr numeric,
  rem_hr numeric,
  awake_hr numeric,
  in_bed_hr numeric,
  total_sleep_hr numeric,
  source text,
  stages_mismatch boolean not null default false,
  raw_file_id uuid not null references public.raw_files (id)
);

create table public.day_coverage (
  day date primary key,
  has_nutrition boolean not null,
  has_sleep boolean not null,
  has_vitals boolean not null,
  has_activity boolean not null,
  metric_count int not null,
  raw_file_id uuid not null references public.raw_files (id),
  source_modified_time timestamptz not null,
  updated_at timestamptz not null default now()
);

create table public.day_overrides (
  day date primary key,
  status text not null check (status in ('complete', 'incomplete')),
  note text,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- training
create table public.exercise_catalog (
  name text primary key,
  unilateral boolean not null default false,
  limiter text,
  first_seen date,
  last_seen date
);

create table public.program_versions (
  version text primary key,
  applied_at timestamptz not null,
  payload jsonb not null,
  raw_file_id uuid not null references public.raw_files (id)
);

create table public.workout_sessions (
  session_id uuid primary key,
  day date not null,
  day_name text not null,
  program_version text,
  session_note text,
  sent_at timestamptz,
  raw_file_id uuid not null references public.raw_files (id),
  source_modified_time timestamptz not null
);
create index workout_sessions_day_idx on public.workout_sessions (day);

create table public.workout_sets (
  session_id uuid not null references public.workout_sessions (session_id) on delete cascade,
  exercise text not null,
  exercise_order int not null,
  set_no int not null,
  weight numeric not null check (weight >= 0),
  reps int not null check (reps between 0 and 100),
  rir int check (rir between 0 and 5),
  unit text not null default 'lb',
  unilateral boolean not null default false,
  note text,
  primary key (session_id, exercise, set_no)
);

-- ---------------------------------------------------------------- notes
create table public.journal_entries (
  id uuid primary key,
  day date not null,
  category text check (category in
    ('Sick', 'Rest day', 'Cardio', 'Injury/Pain', 'Travel', 'Stress', 'Alcohol', 'Other')),
  text text not null default '',
  minutes numeric check (minutes >= 0),
  distance_mi numeric check (distance_mi >= 0),
  deleted_at timestamptz,
  read_by_analysis_id uuid,
  read_at timestamptz,
  edited_after_read boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index journal_entries_day_idx on public.journal_entries (day);

create or replace function public.journal_entries_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  if old.read_by_analysis_id is not null
     and new.read_by_analysis_id is not distinct from old.read_by_analysis_id
     and (new.day, new.category, new.text, new.minutes, new.distance_mi, new.deleted_at)
         is distinct from
         (old.day, old.category, old.text, old.minutes, old.distance_mi, old.deleted_at)
  then
    new.edited_after_read := true;
  end if;
  return new;
end;
$$;

create trigger journal_entries_touch
before update on public.journal_entries
for each row execute function public.journal_entries_touch();

-- ---------------------------------------------------------------- analysis
create table public.analyses (
  id uuid primary key default gen_random_uuid(),
  through_date date not null,
  trigger text not null default 'scheduled',
  status text not null default 'complete' check (status in ('complete', 'failed')),
  input_snapshot jsonb,
  output jsonb,
  model text,
  error text,
  created_at timestamptz not null default now()
);
create index analyses_through_idx on public.analyses (through_date desc, created_at desc);

alter table public.journal_entries
  add constraint journal_entries_read_by_fk
  foreign key (read_by_analysis_id) references public.analyses (id);
