-- prospect_visible_issue_count now mirrors both of normalizeBrandFindings'
-- downgrades (src/lib/prospect-brand.ts): differently formatted artwork is a
-- variant, and a page that does not visibly carry the name is inconclusive.
-- Neither is a real difference, so neither makes "inconsistent
-- communications" visible, and neither may lift a company in the ranking.
--
-- The function backs the rank indexes, so they are rebuilt after it changes.
-- That was done with REINDEX CONCURRENTLY outside this runner; the plain
-- statements below record it and are harmless to repeat.

create or replace function public.prospect_visible_issue_count(issues text[], brand jsonb)
returns integer
language sql
immutable
parallel safe
as $$
  select coalesce(cardinality(issues), 0)
    - case
        when 'inconsistent_communications' = any(coalesce(issues, '{}'::text[]))
         and not exists (
           select 1
             from jsonb_array_elements(case when jsonb_typeof(brand) = 'array' then brand else '[]'::jsonb end) finding
            where finding->>'status' = 'differs'
              and btrim(coalesce(finding->>'area', '')) <> ''
              and btrim(coalesce(finding->>'detail', '')) <> ''
              and not (finding->>'detail' ~* 'different image file from the closest brand image|does not match any brand image.*different shape')
              and not (finding->>'detail' ~* 'does not visibly carry the company name')
         )
        then 1 else 0
      end
$$;

reindex index public.prospect_companies_rank_idx;
reindex index public.prospect_companies_rank_live_idx;
reindex index public.prospect_companies_rank_site_idx;
reindex index public.prospect_companies_rank_live_site_idx;
