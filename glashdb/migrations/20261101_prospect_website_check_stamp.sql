-- When a website was last checked for being alive.
--
-- The corrective pass re-reads companies recorded as having a broken website.
-- Without a stamp, a company that really is broken stays in the candidate set
-- and is checked again on the very next pass, so the sweep loops over the same
-- rows and never reaches the rest of the directory.

alter table public.prospect_companies
  add column if not exists website_check_at timestamptz;

create index if not exists prospect_companies_website_check_idx
  on public.prospect_companies (website_check_at nulls first)
  where website_status = 'broken';
