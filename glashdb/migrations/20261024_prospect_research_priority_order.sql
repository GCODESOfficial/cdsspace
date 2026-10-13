-- Research order.
--
-- The queue was claimed oldest first, so a run spent its first weeks (and its
-- whole AI budget) on whichever rows a register happened to import first,
-- including companies with no website to study and the United States bulk.
--
-- This gives every row a priority the queue can sort on. It is a generated
-- column, so an imported company is ranked the moment it lands and the value
-- can never drift from the row it describes.
--   0  a website, trading, outside the United States  (the real prospects)
--   1  a website, outside the United States
--   2  a website, United States
--   3  no website yet

alter table public.prospect_companies
  add column if not exists research_priority smallint
  generated always as (
    case
      when website is null then 3
      when coalesce(lower(nullif(trim(hq_country), '')), lower(nullif(trim(country), '')), '')
           = any (array['united states','united states of america','usa','u.s.a.','us','u.s.','america']) then 2
      when activity_status is distinct from 'inactive' then 0
      else 1
    end
  ) stored;

-- The queue claims queued rows in priority order, so the index covers exactly
-- that read and nothing else.
create index if not exists prospect_companies_research_order_idx
  on public.prospect_companies (research_priority, created_at)
  where enrichment_status = 'queued';
