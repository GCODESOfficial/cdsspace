-- What kind of money an inflow actually is.
--
-- Every inflow was being counted as revenue, so loan principal from a related
-- company sat in the same line as client payments. For 2026 that put
-- NGN 8,983,346 of borrowings into reported revenue: 44 percent of the stated
-- figure, and it flowed through the profit and loss and the tax line with it.
--
-- Loan principal is a liability and owner capital is equity. Neither is income
-- and neither is taxable, so they must be told apart from trading income
-- before any of these reports can be trusted.
--
-- The kind is backfilled from the free text the team already typed. Anything
-- that is not unmistakable is left as 'unclassified' rather than guessed at,
-- because a guess here lands in a tax figure.

alter table public.finance_inflows
  add column if not exists inflow_kind text not null default 'unclassified';

alter table public.finance_inflows
  drop constraint if exists finance_inflows_kind_check;

alter table public.finance_inflows
  add constraint finance_inflows_kind_check check (inflow_kind in (
    'trading_income',     -- client work: revenue, and taxable
    'client_deposit',     -- paid up front for work: revenue, and taxable
    'loan',               -- principal received: a liability, never income
    'owner_capital',      -- money put in by the owner: equity, never income
    'internal_transfer',  -- our own money moving between our own accounts
    'refund',             -- money coming back to us, reduces the original cost
    'other',              -- deliberately classified as none of the above
    'unclassified'        -- not yet decided by a person
  ));

update public.finance_inflows set inflow_kind = case
  when upper(coalesce(title, '')) like '%LOAN%' then 'loan'
  when upper(coalesce(title, '')) like '%CAPITAL%' then 'owner_capital'
  when upper(coalesce(title, '')) like '%INTERNAL TRANSFER%' then 'internal_transfer'
  when upper(coalesce(title, '')) like '%REIMBURSE%' then 'refund'
  when upper(coalesce(title, '')) like '%DEPOSIT%' then 'client_deposit'
  when upper(coalesce(title, '')) like '%CLIENT%'
    or upper(coalesce(title, '')) like '%RETAINER%'
    or upper(coalesce(title, '')) like '%STUDENT%' then 'trading_income'
  else 'unclassified'
end
where inflow_kind = 'unclassified';

create index if not exists finance_inflows_kind_idx on public.finance_inflows (inflow_kind, received_on);
