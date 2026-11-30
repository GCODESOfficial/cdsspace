-- Tell an email security scanner apart from a reader.
--
-- Every proposal sent to a large company was coming back "opened", and the
-- reading figures were being read as the client's behaviour. They were not.
-- Fifty-five of the sixty-six recorded client openings came from a datacentre:
-- twenty-five from Microsoft, fourteen from Amazon, nine from Facebook. Not
-- one opening from an ordinary office or consumer network outside Nigeria was
-- recorded at all.
--
-- Their fingerprint is identical and impossible as a group of people: Chrome
-- on Windows at 1920x1080 reporting America/Los_Angeles, whether the company
-- is in Dublin, Dubai or Singapore, arriving twenty to forty seconds after the
-- email was sent. That is Microsoft Defender and its equivalents opening every
-- link in an inbox before the recipient sees it.
--
-- 'preview' already means a link-unfurling bot, which answers "it was
-- forwarded" and is genuinely good news. A security scan is not good news and
-- not a share, so it gets its own name rather than inflating either figure.
alter table public.deal_proposal_views drop constraint if exists deal_proposal_views_kind_check;
alter table public.deal_proposal_views add constraint deal_proposal_views_kind_check
  check (kind in ('client', 'internal', 'preview', 'scanner'));

alter table public.invoice_views drop constraint if exists invoice_views_kind_check;
alter table public.invoice_views add constraint invoice_views_kind_check
  check (kind in ('client', 'internal', 'preview', 'scanner'));

-- The networks these arrive from. A company's staff reach us from their own
-- ISP, so an opening that comes from the operator of a cloud is the cloud.
-- Microsoft is the one worth stating plainly: an employee at their desk is on
-- their employer's network, never on Microsoft Corporation's, so this does not
-- catch a prospect who happens to use Office.
create or replace function public.is_scanner_network(network text) returns boolean
  language sql immutable as $$
    select $1 is not null and $1 ~* '(microsoft|amazon|facebook|google|leaseweb|digitalocean|linode|hetzner|ovh|cloudflare|oracle|akamai|fastly|zscaler|proofpoint|mimecast|barracuda|forcepoint|netskope|space exploration)'
  $$;

update public.deal_proposal_views set kind = 'scanner'
 where kind = 'client' and public.is_scanner_network(network);

update public.invoice_views set kind = 'scanner'
 where kind = 'client' and public.is_scanner_network(network);
