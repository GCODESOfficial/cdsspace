-- Sign a Doc: put a signature or a stamp on a document somebody already has.
--
-- The letterhead tool signs a letter this product composed. This signs a file
-- the person brings: a contract from a lawyer, a scanned form, an invoice. The
-- shape is deliberately close to the letterhead's, so the two read alike and
-- the saved signature library serves both.
--
-- Placements are stored as percentages of the page rather than pixels, so the
-- preview at any zoom and the exported PDF at any page size agree.

create extension if not exists pgcrypto;

create table if not exists public.create_sign_documents (
  id uuid primary key default gen_random_uuid(),
  owner_kind text not null check (owner_kind in ('client', 'team', 'admin')),
  owner_id text not null,
  actor_email text,
  title text not null default 'Untitled document',
  -- What was uploaded. An image is laid onto a page of its own aspect ratio at
  -- export, so both kinds come out as a PDF a counterparty can open.
  source_kind text not null check (source_kind in ('pdf', 'image')),
  source_path text not null,
  source_name text,
  source_bytes bigint not null default 0,
  page_count integer not null default 1 check (page_count between 1 and 400),
  -- Page geometry as read at upload: [{ width, height }] in PDF points, used to
  -- turn a percentage placement back into a position on the real page.
  page_sizes jsonb not null default '[]'::jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'awaiting_signatures', 'completed', 'archived')),
  signed_path text,
  signed_name text,
  signed_bytes bigint not null default 0,
  signed_at timestamptz,
  -- The permanent link for a finished document. Tokenised and stable: never a
  -- storage URL and never a database ID.
  share_token text unique,
  share_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists idx_create_sign_documents_owner
  on public.create_sign_documents(owner_kind, owner_id, deleted_at, updated_at desc);

-- Everyone who has to sign. The owner is a participant too, so one page of
-- code places the owner's own signature and an invited signer's alike.
create table if not exists public.create_sign_participants (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.create_sign_documents(id) on delete cascade,
  role text not null default 'invitee' check (role in ('owner', 'invitee')),
  name text,
  email text,
  -- The invitation link. Long, random, and the only authority an invited
  -- signer has: it opens one document and nothing else.
  token text unique,
  status text not null default 'pending'
    check (status in ('pending', 'opened', 'signed', 'declined')),
  message text,
  invited_at timestamptz,
  opened_at timestamptz,
  signed_at timestamptz,
  declined_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_create_sign_participants_document
  on public.create_sign_participants(document_id, created_at);

-- One signature, stamp, date or line of text, placed on one page.
create table if not exists public.create_sign_placements (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.create_sign_documents(id) on delete cascade,
  participant_id uuid references public.create_sign_participants(id) on delete cascade,
  kind text not null check (kind in ('signature', 'stamp', 'initials', 'date', 'text')),
  page_number integer not null default 1 check (page_number >= 1),
  -- Percentages of the page, measured from the top left to the mark's own top
  -- left. Height is derived from the image at export unless it is given.
  x numeric(7,3) not null default 55.000 check (x between -20 and 120),
  y numeric(7,3) not null default 70.000 check (y between -20 and 120),
  width numeric(7,3) not null default 22.000 check (width between 2 and 100),
  height numeric(7,3),
  rotation numeric(6,2) not null default 0 check (rotation between -180 and 180),
  asset_path text,
  asset_name text,
  asset_bytes bigint not null default 0,
  text_value text,
  -- A mark an invited signer has not filled in yet is a placeholder: it is
  -- shown as an empty field to them and is never drawn into the export.
  is_placeholder boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_create_sign_placements_document
  on public.create_sign_placements(document_id, page_number);

drop trigger if exists touch_create_sign_documents_updated_at on public.create_sign_documents;
create trigger touch_create_sign_documents_updated_at
before update on public.create_sign_documents
for each row execute function public.touch_create_updated_at();

drop trigger if exists touch_create_sign_participants_updated_at on public.create_sign_participants;
create trigger touch_create_sign_participants_updated_at
before update on public.create_sign_participants
for each row execute function public.touch_create_updated_at();

drop trigger if exists touch_create_sign_placements_updated_at on public.create_sign_placements;
create trigger touch_create_sign_placements_updated_at
before update on public.create_sign_placements
for each row execute function public.touch_create_updated_at();

insert into public.create_tools
  (slug, name, short_description, category, stage, status, role_access, credit_cost,
   requires_provider, provider_key, is_beta, is_new, is_featured,
   supports_simple_mode, supports_pro_mode, output_formats)
values
  ('sign-a-doc', 'Sign a Doc',
   'Upload a PDF or image, place signatures and a stamp exactly where they belong, invite others to sign, and export the signed PDF.',
   'Documents', 'phase_2', 'active', array['client','team','admin']::text[], 0,
   false, null, false, true, true, true, true, array['PDF']::text[])
on conflict (slug) do update set
  name = excluded.name,
  short_description = excluded.short_description,
  category = excluded.category,
  stage = excluded.stage,
  status = excluded.status,
  role_access = excluded.role_access,
  credit_cost = excluded.credit_cost,
  requires_provider = excluded.requires_provider,
  provider_key = excluded.provider_key,
  is_beta = excluded.is_beta,
  is_new = excluded.is_new,
  is_featured = excluded.is_featured,
  supports_simple_mode = excluded.supports_simple_mode,
  supports_pro_mode = excluded.supports_pro_mode,
  output_formats = excluded.output_formats;
