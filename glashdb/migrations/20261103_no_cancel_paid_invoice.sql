-- An invoice that has been paid cannot be cancelled.
--
-- Cancelling says the money was never owed; a payment says it was received and
-- the work was sold. Holding both at once corrupts revenue, the tax position
-- and the client's own record of what they bought. INV-202609-7507 reached
-- exactly that state: 100 percent paid, NGN 80,000 received, and cancelled.
--
-- The rule lives in the database because the application is not the only way
-- rows change: an import, a console session or a future route would otherwise
-- each need to remember it.

create or replace function public.block_cancelling_paid_invoice()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'cancelled'
     and old.status is distinct from 'cancelled'
     and (old.status = 'paid' or coalesce(old.amount_paid, 0) > 0) then
    raise exception 'Invoice % has been paid and cannot be cancelled. Record a refund or a credit note instead.', old.invoice_number
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists finance_invoices_block_cancel_paid on public.finance_invoices;

create trigger finance_invoices_block_cancel_paid
  before update on public.finance_invoices
  for each row
  execute function public.block_cancelling_paid_invoice();
