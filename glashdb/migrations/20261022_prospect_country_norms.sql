-- How a first approach is made in each country, and what we have learned about
-- doing it well. The norms are researched once per country and then owned by
-- the team: every field can be corrected by hand, and corrections win.

create table if not exists public.prospect_country_norms (
  country_key        text primary key,
  country            text not null,
  summary            text not null default '',
  greeting           text not null default '',
  formality          text not null default '',
  address_style      text not null default '',
  pace               text not null default '',
  language_note      text not null default '',
  prefer             text[] not null default '{}',
  avoid              text[] not null default '{}',
  source             text not null default 'generated',
  is_approved        boolean not null default false,
  edited_by          text,
  generated_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- Lessons the team teaches the writer, either everywhere or in one country.
create table if not exists public.prospect_outreach_training (
  id           uuid primary key default gen_random_uuid(),
  country_key  text,
  kind         text not null default 'note',
  lesson       text not null,
  is_active    boolean not null default true,
  created_by   text,
  created_at   timestamptz not null default now()
);

create index if not exists prospect_outreach_training_country_idx
  on public.prospect_outreach_training (country_key) where is_active;

alter table public.prospect_country_norms enable row level security;
alter table public.prospect_outreach_training enable row level security;
