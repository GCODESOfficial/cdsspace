-- Let the application write to its own recovery table.
--
-- 20261117 enabled row level security AND forced it. Forcing applies the
-- policies to the table owner as well, and the application connects as the
-- owner, so with no policies defined nothing could insert a challenge: every
-- password reset would have failed in production with a 42501.
--
-- The protection that was wanted is still here without forcing, and it is the
-- same shape every other server-only table uses (security_rate_limits,
-- team_email_verifications): RLS on with no policies, so any role that is not
-- the owner is denied everything, and the grants to anon and authenticated are
-- revoked besides. The server reaches this table as the owner; no browser key
-- ever does.

alter table public.staff_password_resets no force row level security;

-- Stated again so this holds whatever the previous migration left behind.
revoke all on public.staff_password_resets from anon, authenticated;
