-- The website rating used to look only for old code (a missing viewport tag, a
-- <font> element), so any site with clean markup scored 100 and read "modern"
-- however it looked. This holds a review of the rendered page: what was measured
-- against published standards and what a visual review saw.
--
-- design_score is 0 to 100. design_review keeps the evidence behind it so a
-- rating can always be explained. design_checked_at is null until a page has
-- been rendered and reviewed, and without a review a site cannot read "modern".
alter table public.prospect_companies
  add column if not exists design_score smallint check (design_score between 0 and 100),
  add column if not exists design_review jsonb,
  add column if not exists design_checked_at timestamptz;
