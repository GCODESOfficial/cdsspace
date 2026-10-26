-- Developer API access for the CDS Space tools.
--
-- The cMeet API already had an application form, a review screen and scoped
-- hashed keys, but only for one product. Chat and Create Studio had none, so a
-- developer wanting two of them had nowhere to ask and we had no single place
-- to see who was building on us.
--
-- These are the same three tables generalised: an application names which tools
-- it wants and what the team does, a key carries that product set plus a tier,
-- and the request log meters it. The cmeet tables are renamed rather than
-- duplicated because a second key system would mean two places to revoke an
-- key from, which is how a revoked key stays alive somewhere. They hold no
-- rows yet, so nothing is migrated.

begin;

create extension if not exists pgcrypto;

alter table if exists public.cmeet_api_applications rename to developer_api_applications;
alter table if exists public.cmeet_api_keys rename to developer_api_keys;
alter table if exists public.cmeet_api_request_log rename to developer_api_request_log;

-- Applications. The tables predate this feature, so every column is added
-- conditionally and the file stays safe to run on a database that never had
-- the cmeet ones.
create table if not exists public.developer_api_applications (
  id uuid primary key default gen_random_uuid(),
  client_user_id uuid references public.profiles(id) on delete set null,
  applicant_name text not null,
  company_name text,
  email text not null,
  website text,
  use_case text not null,
  expected_monthly_calls integer not null default 0 check (expected_monthly_calls >= 0),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- What the applicant builds, in their own words. Separate from the use case:
-- one says who they are, the other says what they want from us.
alter table public.developer_api_applications
  add column if not exists role_description text;

-- Which tools they asked for. An application is for a set, not a single API.
alter table public.developer_api_applications
  add column if not exists products text[] not null default '{}'::text[];

-- The plan an admin grants. Held on the application as the decision, and
-- copied onto each key it issues.
alter table public.developer_api_applications
  add column if not exists tier text not null default 'free'
  check (tier in ('free', 'pro'));

create table if not exists public.developer_api_keys (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references public.developer_api_applications(id) on delete set null,
  client_user_id uuid references public.profiles(id) on delete set null,
  name text not null,
  key_prefix text not null unique,
  secret_hash text not null unique,
  scopes text[] not null default '{}'::text[],
  rate_limit_per_minute integer not null default 60 check (rate_limit_per_minute between 1 and 10000),
  status text not null default 'active' check (status in ('active', 'revoked')),
  issued_by text,
  expires_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- The tools this key may reach, so one key can serve a team using two of them
-- while a reader of the table can still see what it opens.
alter table public.developer_api_keys
  add column if not exists products text[] not null default '{}'::text[];

alter table public.developer_api_keys
  add column if not exists tier text not null default 'free'
  check (tier in ('free', 'pro'));

create table if not exists public.developer_api_request_log (
  id bigserial primary key,
  api_key_id uuid references public.developer_api_keys(id) on delete cascade,
  endpoint text not null,
  response_status integer not null,
  created_at timestamptz not null default now()
);

-- Review queue: pending first, newest first inside that.
create index if not exists developer_api_applications_review_idx
  on public.developer_api_applications (status, created_at desc);

-- One application per email per day is the shape the public form rate limits
-- on, so the lookup is by lowercased email and recency.
create index if not exists developer_api_applications_email_idx
  on public.developer_api_applications (lower(email), created_at desc);

-- Every authenticated request hashes the bearer token and looks it up here, so
-- this index is on the hot path of the public API.
create index if not exists developer_api_keys_secret_idx
  on public.developer_api_keys (secret_hash) where status = 'active';

create index if not exists developer_api_keys_application_idx
  on public.developer_api_keys (application_id, created_at desc);

-- Rate limiting counts a key's requests in the last minute, so the index has
-- to serve that window rather than the whole history.
create index if not exists developer_api_request_log_window_idx
  on public.developer_api_request_log (api_key_id, created_at desc);

alter table public.developer_api_applications enable row level security;
alter table public.developer_api_keys enable row level security;
alter table public.developer_api_request_log enable row level security;

comment on table public.developer_api_applications is
  'Requests for API access to the CDS Space tools, reviewed by an admin who sets the tier.';
comment on table public.developer_api_keys is
  'Issued API keys. Only the sha256 of the secret is stored; the secret itself is shown once at issue.';

commit;
