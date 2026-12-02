-- Companies flowing in on their own, from directories as well as registers.
--
-- Importing was a click per slice: somebody had to sit on the page pressing
-- Continue, once per source, to walk a register of millions. The work now
-- belongs to the server. One inflow run is recorded, and it keeps pulling from
-- every ready source in turn until it is stopped or reaches its limit.
--
-- Business directories join the same pipeline here. A register says a company
-- legally exists; a directory says how it trades, with the website, phone and
-- address research actually works from, so both are imported the same way and
-- their batches sit side by side.

begin;

-- A directory batch is not a register batch, and the difference matters when
-- reading where a company came from.
alter table public.prospect_import_batches
  drop constraint if exists prospect_import_batches_source_kind_check;

alter table public.prospect_import_batches
  add constraint prospect_import_batches_source_kind_check
  check (source_kind in ('url', 'text', 'registry', 'directory', 'email'));

create table if not exists public.prospect_intake_runs (
  id uuid primary key default gen_random_uuid(),
  -- Who started it, so signing out can stop their run.
  started_by text not null,
  started_by_name text,
  status text not null default 'running' check (status in ('running', 'stopped', 'finished')),
  started_at timestamptz not null default now(),
  last_pass_at timestamptz,
  stopped_at timestamptz,
  stopped_reason text,
  -- The source the last pass read, so the page can say what is happening now.
  last_source_key text,
  last_note text,
  created_total integer not null default 0,
  merged_total integer not null default 0,
  last_error text
);

comment on table public.prospect_intake_runs is
  'A background company intake run, pulling from business directories and official registers in turn. At most one is running at a time.';

-- The worker asks one question constantly: is anything running?
create unique index if not exists prospect_intake_runs_one_active
  on public.prospect_intake_runs ((status))
  where status = 'running';

create index if not exists prospect_intake_runs_owner_idx
  on public.prospect_intake_runs (started_by, started_at desc);

alter table public.prospect_intake_runs enable row level security;
revoke all on public.prospect_intake_runs from anon, authenticated;

commit;
