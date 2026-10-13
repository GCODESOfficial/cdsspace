-- Domain discovery.
--
-- A million directory rows carry a company name and no website. Full research
-- on one of those costs as much as research on a real prospect and learns
-- almost nothing, because the findings are read off a website.
--
-- These columns record the cheap pass that looks for the missing site: when it
-- was attempted, how the site was found, and what the evidence was. Stamping
-- the attempt is also how rows are claimed, so a search is never paid twice.

alter table public.prospect_companies
  add column if not exists domain_search_at timestamptz,
  add column if not exists domain_search_method text,
  add column if not exists domain_search_evidence text;

-- The pass reads exactly this set: queued, no website, never looked at.
create index if not exists prospect_companies_domain_search_idx
  on public.prospect_companies (created_at)
  where website is null and domain_search_at is null and enrichment_status = 'queued';
