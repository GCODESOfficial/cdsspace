-- Companies worked back from email addresses.
--
-- A list of recruitment or enquiry addresses identifies companies by the domain
-- they chose themselves, which is stronger evidence than a name typed into a
-- directory. Imports of that kind are recorded as their own source so a batch
-- can still be told apart from a pasted list or a crawled page.

begin;

alter table public.prospect_import_batches
  drop constraint if exists prospect_import_batches_source_kind_check;

alter table public.prospect_import_batches
  add constraint prospect_import_batches_source_kind_check
  check (source_kind in ('url', 'text', 'registry', 'email'));

comment on column public.prospect_import_batches.source_kind is
  'Where the batch came from: a crawled url, pasted text, an official registry, or email addresses worked back to their companies.';

commit;
