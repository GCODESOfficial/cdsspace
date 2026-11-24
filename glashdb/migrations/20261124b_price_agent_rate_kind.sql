-- A rate is either something printed or something done.
--
-- The form asked for a material on every rate, which is the wrong question
-- half the time: a design service has no material, it has deliverables, and a
-- person filling the form in for "Flex banner Design" had nowhere to say what
-- the client actually receives. Asking the right question of each kind is
-- also what lets the agent answer "what do I get for that" rather than only
-- "what does it cost".

alter table public.price_agent_rate_cards
  add column if not exists kind text not null default 'print'
    check (kind in ('print', 'service'));

-- What a service hands over. Printing has a material; a service has a list.
alter table public.price_agent_rate_cards
  add column if not exists deliverables text;

create index if not exists price_agent_rate_cards_kind_idx
  on public.price_agent_rate_cards (kind, active, sort_order);

-- Everything seeded so far is printed material, which the default already
-- says. Anything that was given a material stays a print rate.
update public.price_agent_rate_cards
   set kind = 'print'
 where kind is null;
