-- The Price Agent: one place a salesperson can ask what something costs.
--
-- The prices already exist, scattered: the finance price list, the published
-- pricelists, merch, banners, plans, letterheads. A salesperson on a call
-- cannot open six screens, so they guess, and a guess on a price is the one
-- mistake that costs money both ways. This adds only what is missing: the
-- rates that were never written down anywhere, a way to ask for a price that
-- does not exist yet, and a record of what was asked.

-- 1. Rates charged by area or by unit, which nothing modelled before.
--    Flex banner, flag material, stickers and the like are quoted per square
--    foot or per square metre, and that number lived in people's heads.
create table if not exists public.price_agent_rate_cards (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  material text,
  -- What the price is per: a square foot, a square metre, or a single item.
  unit text not null default 'sq_ft' check (unit in ('sq_ft', 'sq_m', 'item', 'linear_ft', 'linear_m')),
  price_ngn numeric(14,2) not null check (price_ngn >= 0),
  -- Small jobs cost more than their area suggests: setup, offcuts, a trip.
  minimum_charge_ngn numeric(14,2) check (minimum_charge_ngn >= 0),
  -- Printing is sold with and without finishing, so both are quotable.
  finishing_note text,
  lead_time_days integer check (lead_time_days >= 0),
  notes text,
  active boolean not null default true,
  sort_order integer not null default 0,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists price_agent_rate_cards_name_key
  on public.price_agent_rate_cards (lower(name), unit);
create index if not exists price_agent_rate_cards_active_idx
  on public.price_agent_rate_cards (active, sort_order);

-- 2. A price nobody has set yet.
--
-- The honest answer to "what does this cost" is sometimes "nobody has decided".
-- Saying so and routing the question to whoever may decide is worth more than
-- a confident number that turns out to be wrong, so the ask is a record rather
-- than a message that disappears.
create table if not exists public.price_agent_requests (
  id uuid primary key default gen_random_uuid(),
  asked_by_kind text not null default 'admin' check (asked_by_kind in ('admin', 'team')),
  asked_by_id text,
  asked_by_name text,
  asked_by_email text,
  -- What they actually typed, kept verbatim: the phrasing is the requirement.
  question text not null,
  item_label text not null,
  context_note text,
  status text not null default 'open'
    check (status in ('open', 'answered', 'declined', 'withdrawn')),
  answer_price_ngn numeric(14,2) check (answer_price_ngn >= 0),
  answer_unit text,
  answer_note text,
  answered_by text,
  answered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists price_agent_requests_status_idx
  on public.price_agent_requests (status, created_at desc);
-- The same thing asked twice while the first ask is still open is one ask.
create unique index if not exists price_agent_requests_one_open
  on public.price_agent_requests (lower(item_label))
  where status = 'open';

-- 3. The conversation, so a salesperson can leave the page and come back to
--    what they were quoting, and so what was answered can be checked later.
create table if not exists public.price_agent_messages (
  id uuid primary key default gen_random_uuid(),
  viewer_key text not null,
  role text not null check (role in ('user', 'agent')),
  body text not null,
  -- Which records the answer was built from. An answer that cannot show its
  -- sources is a guess, and this is what lets the screen link back to them.
  sources jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists price_agent_messages_viewer_idx
  on public.price_agent_messages (viewer_key, created_at);

-- Reached only through authenticated server routes.
alter table public.price_agent_rate_cards enable row level security;
alter table public.price_agent_requests enable row level security;
alter table public.price_agent_messages enable row level security;
revoke all on public.price_agent_rate_cards from anon, authenticated;
revoke all on public.price_agent_requests from anon, authenticated;
revoke all on public.price_agent_messages from anon, authenticated;

-- Starting rates, so the screen is useful the moment it opens. These are the
-- materials quoted by area that had no home before; every figure stays
-- editable, and nothing here overrides a price already recorded elsewhere.
insert into public.price_agent_rate_cards (name, material, unit, price_ngn, minimum_charge_ngn, lead_time_days, notes, sort_order, created_by)
values
  ('Flex banner printing', 'Flex (440gsm)', 'sq_ft', 1200.00, 12000.00, 2, 'Printed flex for outdoor frames and gantries. Eyelets included.', 10, 'migration'),
  ('Flex banner printing, premium', 'Flex (510gsm)', 'sq_ft', 1600.00, 16000.00, 2, 'Heavier flex for long outdoor runs.', 20, 'migration'),
  ('Flag material printing', 'Knitted polyester', 'sq_ft', 2200.00, 15000.00, 3, 'Dye sublimation on flag fabric. Hemming included.', 30, 'migration'),
  ('Sticker printing, vinyl', 'Self-adhesive vinyl', 'sq_ft', 2500.00, 8000.00, 2, 'Contour cut available on request.', 40, 'migration'),
  ('Sticker printing, transparent', 'Clear vinyl', 'sq_ft', 2800.00, 9000.00, 2, 'For glass and window application.', 50, 'migration'),
  ('One-way vision print', 'Perforated vinyl', 'sq_ft', 3200.00, 12000.00, 3, 'Window graphics that stay see-through from inside.', 60, 'migration'),
  ('SAV on foam board', 'Vinyl on 5mm foam', 'sq_ft', 3500.00, 10000.00, 3, 'Mounted panels for indoor display.', 70, 'migration'),
  ('Vehicle branding wrap', 'Cast vinyl', 'sq_ft', 5500.00, 60000.00, 5, 'Price is material and application only; survey quoted separately.', 80, 'migration')
on conflict do nothing;
