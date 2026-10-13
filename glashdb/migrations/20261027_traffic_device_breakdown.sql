-- What a visit was made on.
--
-- The dashboard's traffic cards open a detailed view, and "which devices do
-- people read us on" is the first question it has to answer. These are derived
-- from the user agent on the server and stored alongside the visit, so the
-- breakdown is a grouped count rather than a parse over every row at read time.

alter table public.traffic_events
  add column if not exists device_type text,
  add column if not exists browser text,
  add column if not exists os text;

create index if not exists traffic_events_device_idx
  on public.traffic_events (device_type) where device_type is not null;
