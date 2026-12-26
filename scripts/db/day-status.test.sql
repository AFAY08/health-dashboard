-- Food counts only on days with 1,800+ kcal; an owner override still wins (20261129000001).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
insert into public.raw_files (id, drive_file_id, md5, name, kind, modified_time, payload, status)
values ('00000000-0000-4000-8000-00000000d501', 'f-ds', 'md5-ds', 'HealthAutoExport-2020-01-01.json', 'health', now(), '{}', 'ingested');
insert into public.daily_metrics (day, metric, value, raw_file_id) values
  ('2020-01-01', 'dietary_energy', 1799, '00000000-0000-4000-8000-00000000d501'),
  ('2020-01-01', 'protein', 90, '00000000-0000-4000-8000-00000000d501'),
  ('2020-01-02', 'dietary_energy', 1800, '00000000-0000-4000-8000-00000000d501'),
  ('2020-01-03', 'protein', 120, '00000000-0000-4000-8000-00000000d501');
insert into public.day_coverage (day, has_nutrition, has_sleep, has_vitals, has_activity, metric_count, raw_file_id, source_modified_time)
select d, true, false, false, false, 1, '00000000-0000-4000-8000-00000000d501', now() from unnest(array['2020-01-01', '2020-01-02', '2020-01-03']::date[]) d;
select t.assert((select status = 'incomplete' from public.day_status where day = '2020-01-01'), '1,799 kcal is incomplete');
select t.assert((select status = 'complete' from public.day_status where day = '2020-01-02'), '1,800 kcal is complete');
select t.assert((select status = 'incomplete' from public.day_status where day = '2020-01-03'), 'food logged without calories is incomplete');
select t.assert(not exists (select 1 from public.metrics_counted where day = '2020-01-01' and metric = 'protein'), 'a sub-1,800 day''s protein is left out of averages');
insert into public.day_overrides (day, status) values ('2020-01-01', 'complete');
select t.assert((select status = 'complete' and overridden from public.day_status where day = '2020-01-01'), 'owner override still wins');
rollback;
