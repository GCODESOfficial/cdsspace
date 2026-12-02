-- What a prospect's website is built with.
--
-- A PHP site, and above all one on an ageing PHP CMS, is a rebuild CDS Space
-- can quote for: the work is moving it onto a typed server framework. The
-- stack is read off the live homepage by our own checker, so it is stored on
-- the company row and filtered as an index lookup rather than being derived
-- from prose at read time.

alter table public.prospect_companies
  add column if not exists website_stack text,
  add column if not exists website_stack_platform text,
  add column if not exists website_stack_confidence text,
  add column if not exists website_stack_evidence jsonb not null default '[]'::jsonb,
  add column if not exists website_stack_at timestamptz;

-- The sweep claims rows by stamping website_stack_at, so the unread set is
-- the hot query and only it needs an index.
create index if not exists prospect_companies_stack_unread_idx
  on public.prospect_companies (research_priority, updated_at desc)
  where website is not null and website_stack_at is null;

create index if not exists prospect_companies_stack_idx
  on public.prospect_companies (website_stack)
  where website_stack is not null;
