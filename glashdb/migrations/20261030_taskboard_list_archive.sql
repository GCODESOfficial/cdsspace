-- Putting a finished list away.
--
-- A list whose work is done had only one exit: delete it, and only after every
-- task in it had been moved or destroyed. So finished lists stayed on the board
-- for good, and the record of what was achieved was the thing standing in the
-- way of tidying up.
--
-- Archiving keeps the list and its tasks exactly as they are and takes them off
-- the board. Restoring puts them back.

alter table public.task_board_lists
  add column if not exists archived_at timestamptz,
  add column if not exists archived_by text;

-- The board reads only the live lists, so that is the read the index serves.
create index if not exists task_board_lists_live_idx
  on public.task_board_lists (board_id, position)
  where archived_at is null;
