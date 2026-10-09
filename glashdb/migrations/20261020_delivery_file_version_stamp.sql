-- A file belongs to the delivery's current version when it is uploaded, so a
-- new version's files never mix with the files the client already reviewed,
-- whichever upload path added them.

create or replace function public.stamp_client_delivery_file_version()
returns trigger
language plpgsql
as $$
begin
  select coalesce(d.current_version, 1) into new.version
    from public.client_deliveries d
   where d.id = new.delivery_id;
  new.version := coalesce(new.version, 1);
  return new;
end;
$$;

drop trigger if exists client_delivery_file_version_stamp on public.client_delivery_files;
create trigger client_delivery_file_version_stamp
before insert on public.client_delivery_files
for each row execute function public.stamp_client_delivery_file_version();
