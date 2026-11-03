-- Requests a team member makes of the company.
--
-- These used to happen in chat, which means they happened wherever the message
-- landed: someone asking to stay in the office overnight told whoever was
-- online, a book request sat in a thread until it was forgotten, and asking for
-- a role to be reviewed had no shape at all, which is the kind of ask people
-- simply do not make if there is nowhere to make it.
--
-- One row per request, with the answer attached. The kinds are deliberately
-- few and named after what people actually ask for; anything else is 'other'
-- rather than a new table.
--
-- A draft is the same row with status 'draft', so a half-written request
-- survives a refresh and a member never loses a long justification. Drafts are
-- invisible to admins: nothing is reviewed until it is submitted.

begin;

create table if not exists public.team_requests (
  id uuid primary key default gen_random_uuid(),
  team_member_id uuid not null references public.team_members(id) on delete cascade,
  kind text not null check (kind in ('overnight_stay', 'book', 'role_review', 'equipment', 'time_off', 'other')),
  -- A one-line summary, which is what a reviewer reads first.
  subject text not null default '',
  -- The member's case, in their own words.
  details text not null default '',
  -- The fields that belong to this kind alone: the nights asked for, the book's
  -- link, the compensation proposed. Kept as one document because a column per
  -- kind would be mostly nulls.
  fields jsonb not null default '{}'::jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'submitted', 'in_review', 'needs_info', 'approved', 'declined', 'withdrawn')),
  -- When the member asked. Null while it is still a draft.
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by text,
  -- Why it was answered that way. Required for a decline, so nobody is turned
  -- down without a reason they can read.
  decision_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A member has one draft per kind, so opening the form twice continues the
-- same unfinished request instead of starting a second one.
create unique index if not exists team_requests_one_draft
  on public.team_requests (team_member_id, kind)
  where status = 'draft';

-- The member's own list, and the admin queue, are the only two reads.
create index if not exists team_requests_member_idx
  on public.team_requests (team_member_id, created_at desc);
create index if not exists team_requests_queue_idx
  on public.team_requests (status, submitted_at desc)
  where status in ('submitted', 'in_review', 'needs_info');

-- The conversation about a request: a question from a reviewer, an answer from
-- the member, the decision itself. Kept so a decision can be read back with
-- what led to it rather than as a bare verdict.
create table if not exists public.team_request_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.team_requests(id) on delete cascade,
  actor_kind text not null check (actor_kind in ('member', 'admin', 'system')),
  actor_name text,
  event_type text not null check (event_type in ('submitted', 'comment', 'status_changed', 'withdrawn')),
  body text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists team_request_events_request_idx
  on public.team_request_events (request_id, created_at);

comment on table public.team_requests is
  'Requests a team member makes of the company: an overnight stay, a book, a review of role and compensation, equipment, time off. Drafts are private to the member until submitted.';

alter table public.team_requests enable row level security;
alter table public.team_request_events enable row level security;
revoke all on public.team_requests from anon, authenticated;
revoke all on public.team_request_events from anon, authenticated;

commit;
