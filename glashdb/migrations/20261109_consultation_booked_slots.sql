-- Consultations become a real appointment rather than a preferred window.
--
-- A request used to carry a weekday and a vague part of the day, which someone
-- then had to turn into an actual time by hand, and nothing stopped two clients
-- asking for the same one. Now the client picks a date and a time in their own
-- timezone, we store the instant, and the database itself refuses a second
-- booking that overlaps the first.
--
-- The guard is an exclusion constraint rather than a lookup in the application,
-- because a lookup loses the race: two people submitting the same slot a
-- moment apart both see it free and both get it. Postgres compares the ranges
-- as the rows are written, so one of them is turned away no matter the timing.

begin;

create extension if not exists btree_gist;

-- The zone the client chose, kept so we write to them about the time they
-- actually picked rather than our translation of it.
alter table public.consultation_requests
  add column if not exists timezone text;

-- How long the slot occupies. Held per row so a longer session can be booked
-- later without every existing appointment silently changing length.
alter table public.consultation_requests
  add column if not exists duration_minutes integer not null default 60
  check (duration_minutes between 15 and 480);

-- When the slot ends, kept as its own column rather than computed in the
-- constraint. Adding an interval to a timestamptz depends on the session
-- timezone, which makes it only stable, and an index expression has to be
-- immutable. Two plain columns sidestep that entirely.
alter table public.consultation_requests
  add column if not exists scheduled_ends_at timestamptz;

create or replace function public.consultation_set_end()
returns trigger
language plpgsql
as $$
begin
  new.scheduled_ends_at := case
    when new.scheduled_at is null then null
    else new.scheduled_at + (coalesce(new.duration_minutes, 60) * interval '1 minute')
  end;
  return new;
end;
$$;

-- A trigger rather than the application, so a booking written by any route,
-- script or hand-run statement still records when it ends.
drop trigger if exists consultation_requests_set_end on public.consultation_requests;
create trigger consultation_requests_set_end
  before insert or update of scheduled_at, duration_minutes
  on public.consultation_requests
  for each row execute function public.consultation_set_end();

update public.consultation_requests
   set scheduled_ends_at = scheduled_at + (coalesce(duration_minutes, 60) * interval '1 minute')
 where scheduled_at is not null and scheduled_ends_at is null;

-- A cancelled or archived request frees its time again, so the guard applies
-- only to appointments still standing.
alter table public.consultation_requests
  drop constraint if exists consultation_requests_no_overlap;

alter table public.consultation_requests
  add constraint consultation_requests_no_overlap
  exclude using gist (tstzrange(scheduled_at, scheduled_ends_at, '[)') with &&)
  where (scheduled_at is not null and scheduled_ends_at is not null and status <> 'archived');

-- The booked-slot lookup the form uses runs over a window of upcoming dates.
create index if not exists consultation_requests_scheduled_idx
  on public.consultation_requests (scheduled_at)
  where scheduled_at is not null;

comment on column public.consultation_requests.timezone is
  'The IANA zone the client booked in, for example Africa/Lagos. The instant itself is in scheduled_at.';

commit;
