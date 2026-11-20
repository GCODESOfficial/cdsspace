-- 20261124_team_biodata.sql
--
-- The core record a company needs to hold for each of its people.
--
-- Most of this is already asked for on paper when somebody joins and then
-- lives in a folder nobody can find at the moment it is needed: who to ring
-- when a person collapses at work, what they are allergic to, where they are
-- actually from, and the account their salary goes to. This puts one copy
-- where it can be found, filled in by the person it belongs to.
--
-- It is deliberately one row per team member rather than an append-only log.
-- A biodata record is a current statement of fact, and a second row for the
-- same person is the beginning of two answers to "what is their blood
-- relative's number".
--
-- What this holds is the most sensitive data in the product: a national
-- identification number, a bank account, and health conditions. Nothing here
-- is reachable without going through a route that checks who is asking, and
-- the bank details are locked once confirmed because a changed account number
-- is how salary theft works.

create table if not exists public.team_biodata (
  id uuid primary key default gen_random_uuid(),
  team_member_id uuid not null unique references public.team_members (id) on delete cascade,

  -- draft while the person is still filling it in, submitted once they have
  -- signed it off. Only a submitted record counts as done.
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  -- When this person's seven days are up. Set per member rather than globally
  -- so somebody who joins in March is not immediately overdue.
  due_at timestamptz,
  submitted_at timestamptz,

  -- Where a person is from. Kept as free text because the answer for a
  -- Nigerian team member, a Rwandan one and a British one do not share a
  -- shape, and a dropdown that does not list someone's state is worse than a
  -- box.
  date_of_birth date,
  place_of_birth text,
  village text,
  lga text,
  state_of_origin text,
  nationality text,
  home_address text,
  personal_phone text,

  -- One identification document. The type is recorded with the number because
  -- "A1234567" means nothing without knowing it is a passport.
  id_type text check (id_type in ('nin', 'passport', 'drivers_licence', 'voters_card')),
  id_number text,

  -- Two referees, each {name, occupation, phone, email, relationship}.
  -- An array rather than six columns: the shape repeats, and the day a third
  -- referee is wanted this does not need a migration.
  referees jsonb not null default '[]'::jsonb,
  -- {name, relationship, phone, alternate_phone, address}
  emergency_contacts jsonb not null default '[]'::jsonb,
  -- {substance, trigger, reaction}. Separated from health notes because an
  -- allergy is actionable in a way that a condition usually is not: somebody
  -- has to know what not to put in the food before the party, not during it.
  allergies jsonb not null default '[]'::jsonb,
  health_notes text,

  -- Files live in private storage. Only the path is kept here, and the bytes
  -- are served by a route that checks the reader.
  passport_path text,
  passport_mime text,
  passport_name text,
  signature_path text,
  signature_mime text,
  -- 'drawn' when signed on screen, 'uploaded' when a file was given.
  signature_source text check (signature_source in ('drawn', 'uploaded')),

  -- Where the salary goes.
  bank_name text,
  bank_account_name text,
  bank_account_number text,
  -- Once the person confirms these, they stop being editable by them. This is
  -- the whole point: an account number that can be changed quietly, by anyone
  -- who gets into an account, is how a payroll is diverted.
  bank_confirmed_at timestamptz,
  bank_locked boolean not null default false,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists team_biodata_status_idx
  on public.team_biodata (status, due_at);

-- Every time the bank details are opened back up, and by whom.
--
-- The lock is only worth having if removing it leaves a mark. Without this,
-- an account number could be unlocked, changed and relocked with nothing to
-- show for it, which is the same as not locking it.
create table if not exists public.team_biodata_bank_unlocks (
  id uuid primary key default gen_random_uuid(),
  team_member_id uuid not null references public.team_members (id) on delete cascade,
  unlocked_by text not null,
  reason text,
  -- What the details were at the moment the lock came off, so a change made
  -- afterwards can be seen for what it is.
  previous_bank_name text,
  previous_account_name text,
  previous_account_number text,
  created_at timestamptz not null default now()
);

create index if not exists team_biodata_bank_unlocks_member_idx
  on public.team_biodata_bank_unlocks (team_member_id, created_at desc);

-- The app connects as the owner of these tables, so row level security is
-- enabled and not forced: forcing it would lock the application out of its
-- own writes. This closes the anonymous key, which is the one that matters.
alter table public.team_biodata enable row level security;
alter table public.team_biodata_bank_unlocks enable row level security;

comment on table public.team_biodata is
  'One current biodata record per team member. Holds national identification, bank and health details: every read goes through a route that checks the reader.';
comment on column public.team_biodata.bank_locked is
  'True once the member confirms their account details. Only a finance officer can lift it, and lifting it is recorded in team_biodata_bank_unlocks.';
