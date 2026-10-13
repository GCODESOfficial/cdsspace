-- Website traffic that is actually countable.
--
-- The old public.traffic_logs could never answer this question: a trigger
-- capped it at 200 rows, the writer used column names the table does not have
-- (ip_address against a column called ip), and nothing on the site ever called
-- the logger. The dashboard therefore read 0 visits and 0 countries, which is
-- exactly what it was showing.
--
-- This table records one row per page view, with no raw IP address: a visitor
-- is a salted daily hash, so the same person is counted once per day without
-- the site storing anything that identifies them.

create table if not exists public.traffic_events (
  id            bigserial primary key,
  occurred_at   timestamptz not null default now(),
  -- ISO-3166 alpha-2, read from the edge, never from the browser.
  country       text,
  path          text,
  referrer_host text,
  visitor_hash  text not null,
  created_at    timestamptz not null default now()
);

-- The summary reads a time window, counts distinct visitors, and groups by
-- country; these three cover all of it.
create index if not exists traffic_events_occurred_idx on public.traffic_events (occurred_at desc);
create index if not exists traffic_events_country_idx on public.traffic_events (country) where country is not null;
create index if not exists traffic_events_visitor_idx on public.traffic_events (visitor_hash, occurred_at desc);

alter table public.traffic_events enable row level security;
