-- Self-serve password recovery for staff accounts.
--
-- Team members, sub admins and marketers are now locked out for twelve hours
-- after three wrong passwords. That limit is only defensible if there is a way
-- back in that does not involve waiting or ringing somebody, and until now
-- there was not: only client accounts could reset themselves.
--
-- One row is one recovery attempt. The code itself is never stored, only an
-- HMAC of it, so a copy of this table does not let anybody into an account.

create table if not exists public.staff_password_resets (
  id uuid primary key default gen_random_uuid(),
  -- Which account store the subject lives in: team_members, sub_admins or the
  -- marketer auth user. Kept explicit so a code issued for one can never be
  -- spent against another.
  audience text not null check (audience in ('team', 'admin', 'marketer')),
  subject_id text not null,
  email text not null,
  otp_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  resend_count integer not null default 1,
  rate_window_started_at timestamptz not null default now(),
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Starting a reset looks for the live challenge for this account.
create index if not exists staff_password_resets_subject_idx
  on public.staff_password_resets (audience, subject_id, created_at desc);

-- Expired and spent rows are swept by age.
create index if not exists staff_password_resets_expiry_idx
  on public.staff_password_resets (expires_at);

-- Nothing in the browser may read or write this table. Every path that touches
-- it runs on the server with the service role, which bypasses RLS; denying all
-- policies here means an anon or authenticated key gets nothing.
alter table public.staff_password_resets enable row level security;
alter table public.staff_password_resets force row level security;

revoke all on public.staff_password_resets from anon, authenticated;
