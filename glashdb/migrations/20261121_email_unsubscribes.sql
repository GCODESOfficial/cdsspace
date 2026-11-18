-- Who has asked not to receive marketing email from us.
--
-- A row here is a standing instruction, not a preference we weigh up: once an
-- address is listed, nothing promotional may be sent to it again. It does not
-- touch transactional mail, which a recipient cannot opt out of and still use
-- the product: an invoice, a password reset, a one-time code or a delivery
-- notice is sent because they asked for it by doing something.
--
-- The row survives a resubscribe (resubscribed_at is set instead of deleting
-- it) because the useful question later is not only who is unsubscribed now
-- but when they asked and what was sent.
create table if not exists public.email_unsubscribes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  scope text not null default 'marketing',
  reason text,
  source text,
  created_at timestamptz not null default now(),
  resubscribed_at timestamptz
);

-- One standing instruction per address per scope. The address is stored
-- lowercased by the application; this keeps that true even if it is not.
create unique index if not exists email_unsubscribes_email_scope_idx
  on public.email_unsubscribes (lower(trim(email)), scope);

-- Every send checks this table, so the lookup has to stay cheap.
create index if not exists email_unsubscribes_active_idx
  on public.email_unsubscribes (lower(trim(email)))
  where resubscribed_at is null;

-- Policies apply to anyone but the owner, which is how the application
-- connects. Forcing them here would stop our own writes, exactly as it did on
-- staff_password_resets.
alter table public.email_unsubscribes enable row level security;
