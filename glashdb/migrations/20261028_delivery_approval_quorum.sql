-- Quality control before work reaches a client.
--
-- A delivery used to publish on one person's say-so, and the Sales Hub send
-- path approved its own submission in the same request, so finished work could
-- reach a client without anyone else having looked at it.
--
-- A delivery now needs either two different admins, or one super admin. The
-- approvals are rows rather than a counter so the record shows who signed off,
-- when, and on which version: re-opening a delivery for a new version clears
-- the quorum, because the work being approved is no longer the work that was
-- reviewed.

create table if not exists public.client_delivery_approvals (
  id              uuid primary key default gen_random_uuid(),
  delivery_id     uuid not null references public.client_deliveries(id) on delete cascade,
  -- The version these eyes actually saw.
  version         integer not null default 1,
  approver_email  text not null,
  approver_member_id text,
  is_super_admin  boolean not null default false,
  note            text,
  created_at      timestamptz not null default now()
);

-- One person counts once per version, however many times they press approve.
create unique index if not exists client_delivery_approvals_person_idx
  on public.client_delivery_approvals (delivery_id, version, lower(approver_email));

create index if not exists client_delivery_approvals_delivery_idx
  on public.client_delivery_approvals (delivery_id, version);

alter table public.client_delivery_approvals enable row level security;
