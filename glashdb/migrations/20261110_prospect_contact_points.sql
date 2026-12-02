-- Contact details added by hand on a prospect.
--
-- Everything on the contact card is discovered: addresses found on the site,
-- numbers read out of DNS, people lifted from an about page. There was nowhere
-- to put what a person learns on a call, so a phone number given over the
-- phone had nowhere to live.
--
-- These sit in their own table rather than in prospect_companies.emails and
-- .phones, because the research pass rewrites those arrays wholesale every
-- time it runs. Anything typed in there would survive only until the next
-- pass, which is the worst kind of data loss: silent, and later.

begin;

create table if not exists public.deal_prospect_contact_points (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references public.deal_prospects(id) on delete cascade,
  kind text not null check (kind in ('email', 'phone', 'social', 'note')),
  value text not null,
  -- What this address or number is for, in the words of whoever added it.
  label text,
  added_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The same address twice on one prospect is a mistake rather than a second
-- contact, and case is not what makes an email different.
create unique index if not exists deal_prospect_contact_points_unique_idx
  on public.deal_prospect_contact_points (prospect_id, kind, lower(value));

-- The card reads every point for one prospect, newest first within a kind.
create index if not exists deal_prospect_contact_points_prospect_idx
  on public.deal_prospect_contact_points (prospect_id, kind, created_at desc);

alter table public.deal_prospect_contact_points enable row level security;

comment on table public.deal_prospect_contact_points is
  'Emails, numbers, profiles and notes added by the team on a prospect. Kept apart from researched contact details, which are rewritten on every research pass.';

commit;
