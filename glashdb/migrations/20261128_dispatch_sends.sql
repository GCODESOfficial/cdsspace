-- 20261128_dispatch_sends.sql
--
-- The dispatch agent sends. Nobody is coming to press the button.
--
-- Every other agent that reaches outside starts off preparing, so somebody
-- can read a few of its messages before it speaks for the company. Dispatch
-- is the exception, and deliberately: it exists because a proposal has to go
-- out at nine in the morning where the reader is, and one that waits for a
-- person to notice has already missed the hour it was timed for.
--
-- Seeding never overwrites a setting somebody has touched, which is right and
-- is also why changing the default in code did not move the row that already
-- existed. This moves it once, and only this field.
--
-- The writer moves too, for a different reason: it no longer sends anything
-- at all, it only writes the proposal and leaves it for dispatch, so showing
-- it as "preparing only" says something about it that is no longer true.

update public.agents
   set autonomy = 'act', updated_at = now()
 where key in ('proposal_dispatch', 'proposal_writer');
