-- Clients reaching each other.
--
-- 1. A client's own cMeet. Rooms a client opens from cMeet are private by
--    default: the CDS Space team is not rung, and only people signed in to a
--    CDS Space account may join (members_only). Friends the client invites by
--    email walk straight in through cmeet_client_invitations.
-- 2. Client-to-client chat, by the email the other person uses on CDS Space.
--    A conversation starts as a request the other person accepts, declines or
--    blocks; messages only flow once it is accepted.
-- 3. Client groups, created by the super admin only. These are ordinary group
--    chat threads (team_chat_threads, kind 'group') marked as client groups in
--    settings, with the clients in team_chat_client_participants, so group
--    messaging and group calls reuse the project-group machinery. No schema
--    change is needed for them beyond what exists.

alter table public.team_meetings
  add column if not exists members_only boolean not null default false;

create table if not exists public.client_direct_threads (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'blocked')),
  -- Who blocked, when status is 'blocked'. Only they can lift it.
  blocked_by uuid references public.profiles(id) on delete set null,
  intro text,
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  last_message_at timestamptz,
  requester_last_read_at timestamptz,
  recipient_last_read_at timestamptz,
  check (requester_id <> recipient_id)
);

-- One conversation per pair of people, whichever of them started it.
create unique index if not exists client_direct_threads_pair_idx
  on public.client_direct_threads (least(requester_id, recipient_id), greatest(requester_id, recipient_id));
create index if not exists client_direct_threads_requester_idx on public.client_direct_threads (requester_id, last_message_at desc);
create index if not exists client_direct_threads_recipient_idx on public.client_direct_threads (recipient_id, last_message_at desc);

create table if not exists public.client_direct_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.client_direct_threads(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists client_direct_messages_thread_idx
  on public.client_direct_messages (thread_id, created_at);

-- Server-side only: the browser never reads these tables directly.
alter table public.client_direct_threads enable row level security;
alter table public.client_direct_messages enable row level security;

-- Looking up client groups for the super admin's list.
create index if not exists team_chat_threads_client_group_idx
  on public.team_chat_threads ((settings->>'client_group'))
  where settings->>'client_group' = 'true';
