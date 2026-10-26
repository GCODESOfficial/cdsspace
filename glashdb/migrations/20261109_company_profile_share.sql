-- The company profile gets its own page and its own shareable link.
--
-- It used to be reachable only as a file behind an admin API call, so there
-- was nowhere to send a prospect and nothing to share. The token is the
-- permanent address of the profile, the same way an invoice has one: it never
-- exposes the storage object, and turning sharing off stops it working.

alter table public.deal_company_profile
  add column if not exists share_token text unique,
  add column if not exists share_enabled boolean not null default false;

-- A profile already uploaded gets a token now, so the page works immediately.
-- Two uuids give 256 bits of randomness with nothing to guess, and need no
-- extension beyond the one this schema already relies on.
update public.deal_company_profile
   set share_token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
 where share_token is null;
