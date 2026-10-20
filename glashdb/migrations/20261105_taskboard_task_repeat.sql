-- Repeating tasks.
--
-- Some work comes back on a rhythm: the Monday report, the daily social check.
-- Each time it had to be typed in again by hand. A task can now carry the days
-- of the week it repeats on, set the way an alarm is: every day, weekdays, or
-- any chosen days (0 = Sunday ... 6 = Saturday, in Lagos time).
--
-- When a repeating task is completed the next occurrence is raised as a new
-- task due on the next chosen day, so each round keeps its own completion
-- record. repeat_next_task_id remembers that occurrence, so reopening and
-- completing the same task again does not raise a second one.

alter table public.task_board_tasks
  add column if not exists repeat_days smallint[],
  add column if not exists repeat_next_task_id uuid
    references public.task_board_tasks(id) on delete set null;
