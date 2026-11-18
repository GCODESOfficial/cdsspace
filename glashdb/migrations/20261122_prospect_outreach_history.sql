-- What we last wrote to a company, so a follow-up can read it.
--
-- The text of a sent email was only kept for companies already on the
-- checklist, as metadata on a pipeline event. Everywhere else it was written,
-- sent and forgotten, so a second email could not refer to the first and
-- nobody could see what had already been said before writing again.
alter table public.prospect_companies
  add column if not exists last_outreach_subject text,
  add column if not exists last_outreach_message text,
  add column if not exists last_outreach_at timestamptz,
  add column if not exists outreach_count integer not null default 0;

comment on column public.prospect_companies.last_outreach_message is
  'The body of the last email sent to this company, so a follow-up can be written from it.';

-- Finding who is due a follow-up: contacted, and not recently.
create index if not exists prospect_companies_last_outreach_idx
  on public.prospect_companies (last_outreach_at desc)
  where last_outreach_at is not null;
