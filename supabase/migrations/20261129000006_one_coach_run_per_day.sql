-- One coach analysis per day. A retry after a timeout, or two overlapping scheduled runs, used to
-- store a second analysis for the same day: duplicate commitments, coach flags, questions and
-- flag-log rows. The submit route checks first (409 "already coached"); this index is the backstop
-- for two requests that pass the check together. Plain (non-coach) analyses are not covered: the
-- one duplicate that exists (2026-11-26) is a plain analysis plus its coach run.
create unique index analyses_one_coach_per_day on public.analyses (through_date) where (output ? 'coach');
