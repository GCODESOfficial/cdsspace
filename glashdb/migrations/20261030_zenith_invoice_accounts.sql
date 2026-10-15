-- Zenith Bank replaces Kuda on invoices, and dollar invoices gain an account.
--
-- Kuda is deactivated rather than deleted: an invoice already sent names the
-- account it was paid into, and a receipt reconciled against that account must
-- stay explicable years later. Setting active = false takes it off every new
-- invoice while leaving the record intact.
--
-- Dollar invoices previously showed no bank account at all, because accounts
-- are selected by the invoice currency and no USD row existed, so they offered
-- Paystack alone. The USD account below sits alongside it.

begin;

-- Off every new invoice, still on record for past ones.
update public.sales_bank_accounts
   set active = false,
       updated_at = now()
 where account_number = '3002258183'
   and bank_name = 'Kuda Bank';

-- Naira.
insert into public.sales_bank_accounts
  (currency, country_code, bank_name, account_name, account_number, logo_url, active, sort_order)
select 'NGN', 'NG', 'Zenith Bank', 'CDS Space Branding Agency Ltd', '1312897650', '/zenith.png', true, 10
 where not exists (
   select 1 from public.sales_bank_accounts
    where account_number = '1312897650' and currency = 'NGN'
 );

-- Dollars, shown alongside the Paystack dollar option.
insert into public.sales_bank_accounts
  (currency, country_code, bank_name, account_name, account_number, logo_url, active, sort_order)
select 'USD', 'NG', 'Zenith Bank', 'CDS Space Branding Agency Ltd', '5076206905', '/zenith.png', true, 10
 where not exists (
   select 1 from public.sales_bank_accounts
    where account_number = '5076206905' and currency = 'USD'
 );

commit;
