-- One row per opening of a public invoice link.
--
-- Proposals have had this since 20261109_deal_proposal_views; invoices had
-- nothing, so "has the client seen the invoice" could only be guessed from
-- whether they paid. The shape deliberately matches deal_proposal_views so the
-- analytics page can read both with one query.
--
-- kind separates the client from noise: 'preview' is a link-unfurling bot
-- (WhatsApp, Slack, an email security scanner) fetching the page because the
-- link was pasted or mailed, and 'internal' is someone signed in to CDS Space
-- looking at an invoice we raised. Only 'client' rows count as views.
create table if not exists public.invoice_views (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.finance_invoices(id) on delete cascade,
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

create index if not exists idx_invoice_views_invoice
  on public.invoice_views(invoice_id, viewed_at desc);
create index if not exists idx_invoice_views_viewed
  on public.invoice_views(viewed_at desc);

alter table public.invoice_views enable row level security;
revoke all on public.invoice_views from anon, authenticated;
