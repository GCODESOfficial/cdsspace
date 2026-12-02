-- What our team wants to recommend, in our own words.
--
-- A proposal is written from the research and from the focus the sender
-- corrects before generating. What was missing is the obvious one: the
-- recommendation the person raising the proposal already has in mind, from a
-- call, a site visit, or simply knowing the client. It is kept on the row so a
-- later rewrite argues the same engagement rather than quietly dropping it.

alter table public.deal_proposals
  add column if not exists recommendations text;
