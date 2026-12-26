-- Business (ADR-042) and Goals (ADR-043), Life Dashboard Build session 3. Computer-only Data tabs; the owner
-- enters everything from the dashboard (owner role + RLS). Additive: new tables only. Money is integer cents.

-- A business the owner runs. kind picks its page: 'tiktok_affiliate' has the post tracker, 'general' only entries.
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(btrim(name)) between 1 and 60),
  kind text not null default 'general' check (kind in ('general', 'tiktok_affiliate')),
  status text not null default 'live' check (status in ('live', 'paused', 'closed')),
  started_on date,
  created_at timestamptz not null default now()
);

-- Revenue, costs (cents) and hours (minutes) logged against a business on a day.
create table public.business_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  day date not null,
  kind text not null check (kind in ('revenue', 'cost', 'hours')),
  amount_cents bigint check (amount_cents between 0 and 100000000000),
  minutes integer check (minutes between 1 and 100000),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  check ((kind = 'hours') = (minutes is not null) and (kind = 'hours') = (amount_cents is null))
);

-- One TikTok Shop affiliate video.
create table public.tiktok_posts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  posted_on date not null,
  link text check (link ~ '^https://' and char_length(link) <= 300),
  item text not null check (char_length(btrim(item)) between 1 and 120),
  hook text check (char_length(hook) <= 200),
  cost_cents bigint check (cost_cents between 0 and 100000000000),
  minutes integer check (minutes between 0 and 10000),
  notes text check (char_length(notes) <= 500),
  created_at timestamptz not null default now()
);

-- A post's numbers at an age: 24h, 72h, or 'final' (later, when commission settles). Unknown stays null.
-- Estimated and settled commission are separate columns and are never added together.
create table public.tiktok_snapshots (
  post_id uuid not null references public.tiktok_posts (id) on delete cascade,
  age text not null check (age in ('24h', '72h', 'final')),
  captured_on date not null,
  views integer check (views >= 0),
  clicks integer check (clicks >= 0),
  orders integer check (orders >= 0),
  gmv_cents bigint check (gmv_cents between 0 and 100000000000),
  est_commission_cents bigint check (est_commission_cents between 0 and 100000000000),
  settled_commission_cents bigint check (settled_commission_cents between 0 and 100000000000),
  updated_at timestamptz not null default now(),
  primary key (post_id, age)
);

-- Business ideas, and each status they've been through (idea, testing, keep, kill) with a reason and a day.
create table public.business_ideas (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  created_at timestamptz not null default now()
);
create table public.business_idea_steps (
  id uuid primary key default gen_random_uuid(),
  idea_id uuid not null references public.business_ideas (id) on delete cascade,
  status text not null check (status in ('idea', 'testing', 'keep', 'kill')),
  reason text not null check (char_length(btrim(reason)) between 1 and 300),
  day date not null,
  created_at timestamptz not null default now()
);

-- Quarterly goals across every area. metric = a tracked number the page computes (null = manual progress).
create table public.life_goals (
  id uuid primary key default gen_random_uuid(),
  quarter text not null check (quarter ~ '^[0-9]{4}-Q[1-4]$'),
  area text not null check (area in ('health', 'training', 'habits', 'finance', 'business', 'life')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  metric text check (metric in ('weight', 'sleep_avg', 'steps_avg', 'workouts', 'habit_rate', 'lift_best',
    'savings', 'net_worth', 'business_revenue', 'business_profit', 'business_hours')),
  metric_arg text check (char_length(metric_arg) <= 80),
  target numeric not null,
  start_value numeric,
  manual_value numeric,
  unit text check (char_length(unit) <= 12),
  status text not null default 'active' check (status in ('active', 'done', 'dropped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index business_entries_business_day on public.business_entries (business_id, day);
create index tiktok_posts_business_posted on public.tiktok_posts (business_id, posted_on);
create index business_idea_steps_idea on public.business_idea_steps (idea_id, day);
create index life_goals_quarter on public.life_goals (quarter);

do $$
declare t text;
begin
  foreach t in array array['businesses', 'business_entries', 'tiktok_posts', 'tiktok_snapshots', 'business_ideas',
                           'business_idea_steps', 'life_goals'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_read on public.%I for select to authenticated using ((select public.is_owner()))', t);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check ((select public.is_owner()))', t);
    execute format('create policy owner_update on public.%I for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()))', t);
    execute format('create policy owner_delete on public.%I for delete to authenticated using ((select public.is_owner()))', t);
  end loop;
end $$;
