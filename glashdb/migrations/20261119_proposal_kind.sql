-- Which kind of proposal this is.
--
-- Until now every proposal was the standard nine slide deck. The Christmas
-- corporate gifting offer uses the same layout and the same slide order, but
-- its own content and its own artwork, so the kind has to travel with the row:
-- the public page, the PDF and the deck export all render from it.
--
-- Existing rows are standard, which is what they have always been.

alter table public.deal_proposals
  add column if not exists kind text not null default 'standard';

alter table public.deal_proposals
  drop constraint if exists deal_proposals_kind_check;

alter table public.deal_proposals
  add constraint deal_proposals_kind_check
  check (kind in ('standard', 'xmas'));

-- The admin list filters by kind, and there will be few Christmas rows beside
-- many standard ones, so the index earns its place.
create index if not exists deal_proposals_kind_idx
  on public.deal_proposals (kind, created_at desc);
