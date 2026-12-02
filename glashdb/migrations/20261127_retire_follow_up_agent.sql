-- 20261127_retire_follow_up_agent.sql
--
-- The follow up agent is gone, and dispatch does its work.
--
-- Two agents able to send a follow up for the same proposal is a way to send
-- the same company the same chase twice, which is the one mistake that turns
-- a patient second email into a reason to block the sender. Dispatch now owns
-- every proposal email that leaves the building, the first one and the
-- follow ups, because the hard part of all of them is the same: what hour it
-- is where the reader is.
--
-- Its row is removed rather than left switched off, so nobody turns it back
-- on later and wonders why some companies hear twice. The ledger of what it
-- did stays: agent_actions is not keyed to the agents table, and what was
-- sent is worth keeping whether or not the thing that sent it still exists.

delete from public.agents where key = 'proposal_follow_up';
