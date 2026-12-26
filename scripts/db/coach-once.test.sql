-- One coach analysis per day (20261129000006): a second coach analysis for the same day is refused,
-- a plain analysis for it and a coach analysis for another day are not.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

begin;
insert into public.analyses (through_date, output) values ('2030-01-01', '{"summary":"s","coach":{"headline":"h"}}');
insert into public.analyses (through_date, output) values ('2030-01-01', '{"summary":"plain"}');
insert into public.analyses (through_date, output) values ('2030-01-02', '{"summary":"s","coach":{"headline":"h"}}');
select t.raises($q$insert into public.analyses (through_date, output) values ('2030-01-01', '{"summary":"s","coach":{"headline":"again"}}')$q$,
  'analyses_one_coach_per_day', 'a second coach analysis for the same day is refused');
rollback;
