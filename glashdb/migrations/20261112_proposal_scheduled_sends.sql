-- A proposal held back until the company is actually at work.
--
-- The send panel already works out the recipient's local time and says when
-- their working day starts. Until now the only thing to do with that was wait
-- up, or send into an overnight inbox and hope. A scheduled send records the
-- exact message, recipients and attachments, and a worker sends it at the hour
-- they open, with nobody at a keyboard.
--
-- The payload is stored rather than rebuilt later on purpose: the proposal may
-- be edited between scheduling and sending, and what goes out must be what was
-- approved, addressed to who it was approved for.

begin;

create table if not exists public.deal_scheduled_sends (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references public.deal_proposals(id) on delete cascade,
  -- The instant it should go. Stored as an instant, which is the only honest
  -- way to record a moment agreed between two time zones.
  send_at timestamptz not null,
  -- What the sender saw when they scheduled it: recipients, opening line,
  -- subject, cover image and whether the profile was attached.
  payload jsonb not null default '{}'::jsonb,
  -- What the recipient's clock said at the time, so the timeline can explain
  -- why this hour was chosen.
  reason text,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'cancelled')),
  attempts integer not null default 0,
  last_error text,
  sent_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The worker asks one question constantly: what is due?
create index if not exists deal_scheduled_sends_due_idx
  on public.deal_scheduled_sends (send_at)
  where status = 'pending';

-- A proposal may have one send waiting at a time. Scheduling again replaces
-- the first rather than sending the same proposal twice.
create unique index if not exists deal_scheduled_sends_one_pending
  on public.deal_scheduled_sends (proposal_id)
  where status = 'pending';

create index if not exists deal_scheduled_sends_proposal_idx
  on public.deal_scheduled_sends (proposal_id, created_at desc);

comment on table public.deal_scheduled_sends is
  'Proposals waiting to be emailed at a chosen moment, usually the start of the recipient company''s working day.';

alter table public.deal_scheduled_sends enable row level security;
revoke all on public.deal_scheduled_sends from anon, authenticated;

commit;
