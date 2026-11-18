-- Everything deleted from the live product, kept.
--
-- Deleting a client or a team member has to really remove them from the
-- working system: they stop appearing in lists, they lose access, and nobody
-- has to remember that a row is "sort of" gone. But the record itself is still
-- needed afterwards, for a dispute about work that was done, an audit, a
-- payroll question, or the ordinary case of someone deleted by mistake.
--
-- So the row is copied here first and then deleted for real. This table is not
-- read by any product surface: it is the cold copy, written once at the moment
-- of deletion and read only when somebody goes looking.
create table if not exists public.deleted_records (
  id uuid primary key default gen_random_uuid(),
  -- Which table the row came from, and its primary key there.
  source_table text not null,
  source_id text not null,
  -- The whole row as it stood, so nothing depends on which columns existed.
  record jsonb not null,
  -- Rows from other tables that belonged to it and went with it.
  related jsonb,
  -- A short human label so the archive can be searched without opening rows.
  label text,
  deleted_by text,
  reason text,
  deleted_at timestamptz not null default now(),
  -- Set when a record has been put back, so a restore is not silent.
  restored_at timestamptz,
  restored_by text
);

create index if not exists deleted_records_source_idx
  on public.deleted_records (source_table, deleted_at desc);
create index if not exists deleted_records_source_id_idx
  on public.deleted_records (source_table, source_id);
-- Finding a person by name or address long after the fact.
create index if not exists deleted_records_label_idx
  on public.deleted_records (lower(label));

-- Policies apply to anyone but the owner, which is how the application
-- connects. Forcing them would stop the archive being written at all.
alter table public.deleted_records enable row level security;
