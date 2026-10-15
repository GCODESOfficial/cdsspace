-- Companies with an email found come first in the prospect directory.
--
-- "Email found" means the company's emails list has at least one entry; every
-- decision-maker email from a contact search is also written there. The
-- function is IMMUTABLE so it can back an index, and the indexes mirror the
-- existing default-sort ones (all, live, with a website, both) with the email
-- flag in front, so the list keeps answering from an index at 1.6m rows.
--
-- Applied with CREATE INDEX CONCURRENTLY outside this runner, so the busy
-- table was never locked; "if not exists" makes this file a no-op afterwards.

create or replace function public.prospect_has_email(emails jsonb)
returns boolean
language sql
immutable
parallel safe
as $$ select coalesce(jsonb_typeof(emails) = 'array' and jsonb_array_length(emails) > 0, false) $$;

create index if not exists prospect_companies_email_first_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, deal_score desc, updated_at desc);

create index if not exists prospect_companies_email_first_live_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, deal_score desc, updated_at desc)
  where activity_status <> 'inactive';

create index if not exists prospect_companies_email_first_site_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, deal_score desc, updated_at desc)
  where website is not null;

create index if not exists prospect_companies_email_first_live_site_idx
  on public.prospect_companies (public.prospect_has_email(emails) desc, deal_score desc, updated_at desc)
  where activity_status <> 'inactive' and website is not null;
