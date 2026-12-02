-- Keeps the research copy as it was first written, before it is rewritten to
-- argue from what a company stands to gain.
--
-- The rewrite is a language change over evidence that was gathered once and is
-- not being gathered again, so the original has to survive it: without this
-- column a bad rewrite would be unrecoverable, and there would be no way to
-- show what was actually observed if anyone asked. It also makes the rewrite
-- idempotent, because a row that already has an original has been done.
alter table public.prospect_companies
  add column if not exists research_copy_original jsonb;

comment on column public.prospect_companies.research_copy_original is
  'The pain_points, how_we_help and outreach_angle as first written, kept before the value-first rewrite.';
