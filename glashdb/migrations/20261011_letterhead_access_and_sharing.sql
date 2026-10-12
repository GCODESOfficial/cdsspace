-- Who may open the Executive Board letterhead page, and who may see a document.
--
-- Two separate questions, deliberately kept apart:
--
--   executive_board_letterhead_access - which sub-admins can reach the page at
--   all. The super admin picks them on the page itself, so granting a colleague
--   access never means editing the permissions screen.
--
--   create_letterhead_shares - who else may see one particular document. The
--   super admin sees every Executive Board document; a sub-admin sees their own
--   and only those shared with them by name.
--
-- Both key on the same value the application already uses to identify an admin:
-- the team member id when there is one, otherwise the email address.

create table if not exists public.executive_board_letterhead_access (
  member_key text primary key,
  email text not null,
  name text,
  granted_by text,
  created_at timestamptz not null default now()
);

comment on table public.executive_board_letterhead_access is
  'Sub-admins allowed into the Executive Board letterhead page, chosen by the super admin on that page.';

create table if not exists public.create_letterhead_shares (
  letterhead_id uuid not null references public.create_letterheads(id) on delete cascade,
  subject_key text not null,
  subject_email text not null,
  granted_by text,
  created_at timestamptz not null default now(),
  primary key (letterhead_id, subject_key)
);

create index if not exists idx_create_letterhead_shares_subject
  on public.create_letterhead_shares(subject_key);

comment on table public.create_letterhead_shares is
  'Per-document sharing. A document is visible to its owner, to the super admin, and to anyone listed here.';

alter table public.executive_board_letterhead_access enable row level security;
alter table public.create_letterhead_shares enable row level security;
