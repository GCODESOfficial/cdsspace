-- 20261105_lock_anon_client_tables.sql
--
-- The last two tables the published browser key could still name.
--
-- merch_orders and recurring_designs belong to a signed-in client. Their
-- remaining policies are conditional, so an anonymous caller already matched
-- no rows, but the grant itself had no reason to exist: both are reached
-- through /api/glashdb/query, which requires a verified client and scopes
-- every statement to that client's own user_id. Only `authenticated` keeps
-- its scoped access.
revoke all privileges on public.merch_orders from anon;
revoke all privileges on public.recurring_designs from anon;
