-- "Broken website" became one of the issues the directory sells against.
-- Companies already researched carry the evidence (website_status = 'broken')
-- but not the tag, so this backfills it rather than making the team re-run
-- research over a million rows.

update public.prospect_companies
   set issues = array_append(issues, 'broken_website')
 where website_status = 'broken'
   and not (issues && array['broken_website']::text[]);
