-- Finding the addresses a company publishes.
--
-- Full research reads contact details, but it costs model tokens and only
-- reaches companies the queue has got to. Most of the directory will wait a
-- long time for that, while the addresses are sitting on the companies' own
-- contact pages.
--
-- These columns record the cheap pass that reads those pages: when it was
-- tried, and what it found. Stamping the attempt is also how rows are claimed,
-- so no site is fetched twice.

alter table public.prospect_companies
  add column if not exists contact_search_at timestamptz,
  add column if not exists contact_search_result text;

create index if not exists prospect_companies_contact_search_idx
  on public.prospect_companies (research_priority, created_at)
  where website is not null and contact_search_at is null;
