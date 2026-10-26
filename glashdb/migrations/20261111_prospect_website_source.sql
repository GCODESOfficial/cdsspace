-- Companies can now be added by pasting their website addresses.
--
-- The batch table records where an import came from, and its check constraint
-- listed only the four sources that existed. Without this the new source is
-- rejected at the moment of saving, after the sites have already been read.

alter table public.prospect_import_batches
  drop constraint if exists prospect_import_batches_source_kind_check;

alter table public.prospect_import_batches
  add constraint prospect_import_batches_source_kind_check
  check (source_kind = any (array['url', 'text', 'registry', 'email', 'website']));
