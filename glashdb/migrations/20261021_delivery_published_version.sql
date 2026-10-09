-- The version a client can see. While the team prepares the next version
-- after a change request, the client keeps seeing the last version that was
-- released to them, along with the review thread, instead of the delivery
-- disappearing until it is sent again.

alter table public.client_deliveries
  add column if not exists published_version int not null default 0;

update public.client_deliveries
   set published_version = current_version
 where published_at is not null
   and published_version = 0;
