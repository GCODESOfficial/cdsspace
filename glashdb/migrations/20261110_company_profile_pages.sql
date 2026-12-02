-- Page images for the company profile.
--
-- Reading the profile used to mean downloading the whole PDF and rendering it
-- in the reader's browser: ten megabytes before the first page appeared. The
-- pages are now rendered once, when the profile is uploaded, and served as
-- ordinary images that load lazily, so a reader fetches a couple of hundred
-- kilobytes to see the cover instead of the entire document.
--
-- The PDF itself is untouched and remains what the download button serves.

alter table public.deal_company_profile
  add column if not exists page_count integer not null default 0,
  -- Where the rendered pages live, under the same private prefix as the file.
  add column if not exists pages_prefix text,
  -- Bumped whenever pages are rendered again, so a cached page cannot outlive
  -- the upload it came from.
  add column if not exists pages_version text;
