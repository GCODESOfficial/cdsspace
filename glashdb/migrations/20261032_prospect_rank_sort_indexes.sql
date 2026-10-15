-- One index per directory sort, each led by the outreach ranking (email found,
-- then visible issues; see 20261030/20261031). Without them every sort other
-- than the default had to sort its whole ranked group in memory, which was
-- instant on page one but took seconds a few pages in (twelve seconds at
-- 90,000 rows on name A to Z). With them every sort reads straight from an
-- index at any depth.
--
-- The column lists must stay identical to the ORDER BY the prospect
-- generation route builds (OUTREACH_RANK then SORTS), or the planner will not
-- use them. Applied with CREATE INDEX CONCURRENTLY outside this runner.

create index if not exists prospect_companies_rank_score_asc_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, deal_score asc, updated_at desc);

create index if not exists prospect_companies_rank_name_asc_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, name_key asc);

create index if not exists prospect_companies_rank_name_desc_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, name_key desc);

create index if not exists prospect_companies_rank_founded_new_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, founded_year desc nulls last);

create index if not exists prospect_companies_rank_founded_old_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, founded_year asc nulls last);

create index if not exists prospect_companies_rank_staff_desc_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, employee_count desc nulls last);

create index if not exists prospect_companies_rank_staff_asc_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, employee_count asc nulls last);

create index if not exists prospect_companies_rank_countries_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, country_count desc, deal_score desc);

create index if not exists prospect_companies_rank_newest_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc, created_at desc);
