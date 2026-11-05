-- An ID card number for every team member.
--
-- A member has only ever been identifiable by a UUID, which is right for the
-- database and useless on a lanyard, in a payroll line or over the phone. This
-- gives each one a short number that a person can read out, keyed to the order
-- they joined so it carries a little meaning, and never reused once issued.
--
-- The number is assigned by the database rather than by whichever screen
-- happens to create the member, so an account made by an invite, by an admin,
-- or by a future import all get one and all get it the same way.

alter table public.team_members
  add column if not exists staff_number text;

-- Issued once and never silently changed: a card already printed must keep
-- meaning what it says.
create unique index if not exists team_members_staff_number_key
  on public.team_members (staff_number)
  where staff_number is not null;

-- The counter behind the number. A sequence rather than max()+1 so two
-- accounts created at the same moment cannot be handed the same card.
create sequence if not exists public.team_staff_number_seq as bigint start with 1;

create or replace function public.next_team_staff_number()
returns text
language sql
volatile
as $$
  select 'CDS-' || lpad(nextval('public.team_staff_number_seq')::text, 4, '0');
$$;

create or replace function public.assign_team_staff_number()
returns trigger
language plpgsql
as $$
begin
  if new.staff_number is null or btrim(new.staff_number) = '' then
    new.staff_number := public.next_team_staff_number();
  end if;
  return new;
end;
$$;

drop trigger if exists team_members_assign_staff_number on public.team_members;
create trigger team_members_assign_staff_number
  before insert on public.team_members
  for each row
  execute function public.assign_team_staff_number();

-- Backfill in joining order, so the numbers read as a history rather than as
-- whatever order the rows happened to come back in.
do $$
declare
  member record;
begin
  for member in
    select id from public.team_members
     where staff_number is null
     order by coalesce(joined_at, created_at), created_at, id
  loop
    update public.team_members
       set staff_number = public.next_team_staff_number()
     where id = member.id;
  end loop;
end;
$$;
