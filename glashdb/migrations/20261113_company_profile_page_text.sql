-- The company profile, readable in the visitor's language.
--
-- The profile is a designed PDF: its words are set into artwork, so the
-- document itself cannot be re-typeset into French or Spanish. Its text can be
-- read out of it, though, and that is enough to show a visitor each page in
-- their own language and to hand them a plain CDS-branded edition they can
-- keep.
--
-- The text is pulled out once and kept here rather than re-read on every
-- visit, because reading twenty pages of a ten megabyte document to answer one
-- request is work nobody should pay for twice. It is tied to the uploaded
-- file, so replacing the profile discards it.

alter table public.deal_company_profile
  -- One entry per page, in page order, as the words appear in the document.
  add column if not exists page_text jsonb,
  -- The file the text was read from. Different file, stale text.
  add column if not exists page_text_source text;

comment on column public.deal_company_profile.page_text is
  'The words of each page of the uploaded profile, in page order, for translating the reading view and the translated download.';
