-- A day's food counts only if it reached 1,800 kcal (owner's rule, 2026-11-29). Below that it's a
-- partial log: status 'incomplete', so its nutrition drops out of every average (metrics_counted).
-- An owner override (day page "Day status") still wins. Same columns as before, so dependents
-- (metrics_counted) are untouched.
create or replace view public.day_status with (security_invoker = true) as
select
  c.day,
  case
    when c.day >= public.local_today() then 'in_progress'
    when o.status is not null then o.status
    when c.has_nutrition and coalesce((select m.value from public.daily_metrics m
                                       where m.day = c.day and m.metric = 'dietary_energy'), 0) >= 1800 then 'complete'
    else 'incomplete'
  end as status,
  (o.status is not null and c.day < public.local_today()) as overridden,
  c.has_nutrition, c.has_sleep, c.has_vitals, c.has_activity, c.metric_count
from public.day_coverage c
left join public.day_overrides o on o.day = c.day;
