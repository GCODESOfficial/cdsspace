-- The CDS Space company profile, uploaded once on the Proposals page and
-- attached, when the sender ticks it, next to the proposal PDF. One current
-- file; replacing it swaps the row. The PDF itself lives in the private
-- deals-assets storage bucket; only its path is kept here.

create table if not exists public.deal_company_profile (
  id text primary key default 'global' check (id = 'global'),
  storage_path text not null,
  file_name text not null,
  size_bytes bigint not null,
  uploaded_by text,
  uploaded_at timestamptz not null default now()
);

alter table public.deal_company_profile enable row level security;
