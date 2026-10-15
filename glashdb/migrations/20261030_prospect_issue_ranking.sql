-- The prospect directory ranks companies: email found first, then the number
-- of issues the list actually shows (most first, none last), then the chosen
-- sort.
--
-- "Shows" matters: the list hides "inconsistent communications" unless a
-- brand check found a real difference (companyForOutput in the prospect
-- generation route, normalizeBrandFindings in src/lib/prospect-brand.ts). The
-- count here applies the same rule, so a company never ranks on an issue the
-- reader cannot see.
--
-- These indexes supersede the email-only ones from 20261029. Applied with
-- CREATE/DROP INDEX CONCURRENTLY outside this runner so the busy table was
-- never locked; "if (not) exists" makes this file a no-op afterwards.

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
              and coalesce(finding->>'area', '') <> ''
              and coalesce(finding->>'detail', '') <> ''
              and not (finding->>'detail' ~* 'different image file from the closest brand image|does not match any brand image.*different shape')
         )
        then 1 else 0
      end
$$;

drop index if exists public.prospect_companies_email_first_idx;
drop index if exists public.prospect_companies_email_first_live_idx;
drop index if exists public.prospect_companies_email_first_site_idx;
drop index if exists public.prospect_companies_email_first_live_site_idx;

create index if not exists prospect_companies_rank_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, deal_score desc, updated_at desc);

create index if not exists prospect_companies_rank_live_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, deal_score desc, updated_at desc)
  where activity_status <> 'inactive';

create index if not exists prospect_companies_rank_site_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, deal_score desc, updated_at desc)
  where website is not null;

create index if not exists prospect_companies_rank_live_site_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, deal_score desc, updated_at desc)
  where activity_status <> 'inactive' and website is not null;
