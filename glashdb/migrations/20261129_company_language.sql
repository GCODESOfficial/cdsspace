-- 20261129_company_language.sql
--
-- The language a company does business in, so a proposal arrives in it.
--
-- The translation machinery has been there all along and waits for the reader
-- to choose a language, which only helps the readers who notice the control.
-- A proposal to a Brazilian company should arrive in Portuguese without
-- anybody pressing anything.
--
-- Kept on the company so it is detected once and corrected once, and copied
-- onto the proposal so a document sent last month still says which language
-- it was sent in after somebody changes the company record.

alter table public.prospect_companies
  add column if not exists language_code text,
  add column if not exists language_basis text;

alter table public.deal_proposals
  add column if not exists language_code text;

comment on column public.prospect_companies.language_code is
  'The language this company works in, from the lang their site declares or, failing that, their country. Null means nobody has established one and English is used.';
comment on column public.deal_proposals.language_code is
  'The language this proposal was written and sent in, fixed at the moment of sending.';
