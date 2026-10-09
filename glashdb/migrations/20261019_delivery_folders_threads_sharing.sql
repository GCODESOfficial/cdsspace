-- Delivery folders, review threads, versions, and client-team sharing.
--
-- Deliveries were single flat rows. They now sit in folders: one per calendar
-- month (Africa/Lagos) for subscription work, or one per order otherwise, so a
-- month of designs reads as one thread. Each delivery keeps every version it
-- was sent in, clients can comment, approve or request changes, and a client
-- can share a delivery or a whole folder with teammates they invite by email.

create table if not exists public.client_delivery_folders (
  id uuid primary key default gen_random_uuid(),
  client_user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('subscription_month', 'order')),
  subscription_id uuid references public.subscriptions(id) on delete set null,
  design_request_id uuid references public.design_requests(id) on delete set null,
  period_month date,
  title text not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind <> 'subscription_month' or period_month is not null)
);

create unique index if not exists client_delivery_folders_month_unique
  on public.client_delivery_folders (client_user_id, period_month)
  where kind = 'subscription_month';
create unique index if not exists client_delivery_folders_order_unique
  on public.client_delivery_folders (design_request_id)
  where kind = 'order' and design_request_id is not null;
create index if not exists client_delivery_folders_client_idx
  on public.client_delivery_folders (client_user_id, period_month desc nulls last, created_at desc);

alter table public.client_deliveries
  add column if not exists folder_id uuid references public.client_delivery_folders(id) on delete set null,
  add column if not exists current_version int not null default 1;
create index if not exists client_deliveries_folder_idx
  on public.client_deliveries (folder_id, created_at desc) where folder_id is not null;

-- Every time a delivery is sent again with new files, a new version is kept.
create table if not exists public.client_delivery_versions (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.client_deliveries(id) on delete cascade,
  version int not null check (version >= 1),
  note text,
  created_by text,
  created_at timestamptz not null default now(),
  unique (delivery_id, version)
);

alter table public.client_delivery_files
  add column if not exists version int not null default 1;
create index if not exists client_delivery_files_version_idx
  on public.client_delivery_files (delivery_id, version);

-- The review thread on a delivery.
create table if not exists public.client_delivery_comments (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.client_deliveries(id) on delete cascade,
  version int not null default 1,
  author_kind text not null check (author_kind in ('client', 'admin', 'team')),
  author_id text not null,
  author_name text not null,
  kind text not null default 'comment' check (kind in ('comment', 'approval', 'revision_request')),
  body text not null default '',
  file_id uuid references public.client_delivery_files(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists client_delivery_comments_delivery_idx
  on public.client_delivery_comments (delivery_id, created_at);

-- A client's teammates, invited by email.
create table if not exists public.client_team_members (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.profiles(id) on delete cascade,
  email text not null check (email = lower(email)),
  member_user_id uuid references public.profiles(id) on delete set null,
  status text not null default 'invited' check (status in ('invited', 'active', 'removed')),
  invite_token uuid not null default gen_random_uuid() unique,
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (owner_user_id, email)
);
create index if not exists client_team_members_member_idx
  on public.client_team_members (member_user_id) where status = 'active';

-- What a client has shared with a teammate: one delivery, or a whole folder.
create table if not exists public.client_delivery_shares (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.profiles(id) on delete cascade,
  team_member_id uuid not null references public.client_team_members(id) on delete cascade,
  delivery_id uuid references public.client_deliveries(id) on delete cascade,
  folder_id uuid references public.client_delivery_folders(id) on delete cascade,
  created_at timestamptz not null default now(),
  check ((delivery_id is null) <> (folder_id is null))
);
create unique index if not exists client_delivery_shares_delivery_unique
  on public.client_delivery_shares (team_member_id, delivery_id) where delivery_id is not null;
create unique index if not exists client_delivery_shares_folder_unique
  on public.client_delivery_shares (team_member_id, folder_id) where folder_id is not null;

-- Version 1 for every delivery already sent.
insert into public.client_delivery_versions (delivery_id, version, note, created_by, created_at)
select d.id, 1, null, d.created_by, coalesce(d.published_at, d.submitted_at, d.created_at)
  from public.client_deliveries d
on conflict (delivery_id, version) do nothing;

-- Existing subscription deliveries go into their client's month folder.
insert into public.client_delivery_folders (client_user_id, kind, subscription_id, period_month, title, created_by)
select distinct on (d.client_user_id, r.quota_period_start)
       d.client_user_id, 'subscription_month', r.subscription_id, r.quota_period_start,
       upper(to_char(r.quota_period_start, 'Mon YYYY')), 'migration'
  from public.client_deliveries d
  join public.design_requests r on r.id = d.source_design_request_id
 where r.subscription_id is not null
   and r.quota_period_start is not null
   and d.client_user_id is not null
 order by d.client_user_id, r.quota_period_start, d.created_at
on conflict do nothing;

update public.client_deliveries d
   set folder_id = f.id
  from public.design_requests r
  join public.client_delivery_folders f
    on f.kind = 'subscription_month' and f.period_month = r.quota_period_start
 where r.id = d.source_design_request_id
   and f.client_user_id = d.client_user_id
   and r.subscription_id is not null
   and d.folder_id is null;
