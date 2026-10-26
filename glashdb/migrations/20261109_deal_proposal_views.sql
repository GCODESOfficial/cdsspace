-- One row per opening of a proposal link, with what the visit can tell us:
-- the device, where it was opened from, the reader's time zone, how long
-- they stayed and how far they read.
--
-- kind separates the client from noise: 'preview' is a link-unfurling bot
-- (WhatsApp, Slack, LinkedIn...) fetching the page because the link was
-- pasted somewhere, and 'internal' is someone signed in to CDS Space looking
-- at their own proposal. Only 'client' rows count as views.
create table if not exists public.deal_proposal_views (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references public.deal_proposals(id) on delete cascade,
  kind text not null default 'client' check (kind in ('client', 'internal', 'preview')),
  viewed_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  seconds_active integer not null default 0 check (seconds_active >= 0),
  max_depth smallint not null default 0 check (max_depth between 0 and 100),
  device_type text,
  os_name text,
  browser_name text,
  bot_name text,
  user_agent text,
  -- A one-way hash of the address and browser, so repeat visits from one
  -- device can be counted without keeping the address itself.
  visitor_key text,
  city text,
  region text,
  country text,
  country_code text,
  network text,
  timezone text,
  language text,
  screen text,
  referrer text
);

create index if not exists idx_deal_proposal_views_proposal
  on public.deal_proposal_views(proposal_id, viewed_at desc);

-- What the last send used, so "Resend" repeats it exactly.
alter table public.deal_proposals add column if not exists last_send jsonb;
