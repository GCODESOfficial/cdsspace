-- Second sign-in step for the super admin.
--
-- After the password is accepted the super admin must also prove one of:
-- a registered device passkey, or a one-time code sent to a fixed personal
-- email, company email or phone number. A session is only issued once a row
-- here is consumed, so there is no path to a super-admin session without it.

create table if not exists public.admin_mfa_challenges (
  id uuid primary key default gen_random_uuid(),
  -- Ties the challenge to one password-verified sign-in attempt.
  attempt_id text not null,
  admin_email text not null,
  method text not null check (method in ('passkey', 'personal_email', 'company_email', 'phone', 'passkey_registration')),
  -- sha256 of the code (never the code itself), or the WebAuthn challenge.
  secret_hash text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  ip_hash text,
  created_at timestamptz not null default now()
);

create index if not exists admin_mfa_challenges_attempt_idx
  on public.admin_mfa_challenges (attempt_id, created_at desc);
create index if not exists admin_mfa_challenges_expiry_idx
  on public.admin_mfa_challenges (expires_at);

create table if not exists public.admin_passkeys (
  id uuid primary key default gen_random_uuid(),
  admin_email text not null,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null default 0,
  transports text[] not null default '{}',
  device_type text,
  backed_up boolean not null default false,
  label text not null default 'Passkey',
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists admin_passkeys_email_idx
  on public.admin_passkeys (lower(admin_email));

-- Server-side only: these tables are never read from the browser.
alter table public.admin_mfa_challenges enable row level security;
alter table public.admin_passkeys enable row level security;
