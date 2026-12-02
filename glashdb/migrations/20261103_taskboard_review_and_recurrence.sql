-- 20261103_taskboard_review_and_recurrence.sql
--
-- Two things the board could not do.
--
-- First, work finished by someone other than the person who raised it simply
-- vanished into the completed pile. Nobody checked it, and the person who
-- asked for it found out by noticing it was gone. A task completed by anyone
-- else now waits as submitted work until the person who raised it, or someone
-- who manages the board, has looked at it.
--
-- Second, the recurring work on this board ("Daily Post on X, FB, IN") was
-- recurring only in its title: completing it ended it. A task can now carry a
-- repeat rule, and approving or completing one raises the next.
--
-- The repeat_days and repeat_next_task_id columns already existed on this
-- table, unused and unreferenced by any migration. They are adopted here
-- rather than duplicated.

alter table public.task_board_tasks
  add column if not exists review_state text,
  add column if not exists submitted_at timestamptz,
  add column if not exists submitted_by_kind text,
  add column if not exists submitted_by_id text,
  add column if not exists submitted_by_name text,
  add column if not exists review_note text,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by_name text,
  add column if not exists repeat_rule text,
  add column if not exists repeat_interval integer not null default 1,
  add column if not exists repeat_until date,
  add column if not exists repeat_days smallint[],
  add column if not exists repeat_next_task_id uuid,
  add column if not exists repeat_source_task_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'task_board_tasks_review_state_check'
       and conrelid = 'public.task_board_tasks'::regclass
  ) then
    alter table public.task_board_tasks
      add constraint task_board_tasks_review_state_check
      check (review_state is null or review_state in ('submitted', 'in_review', 'changes_requested'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'task_board_tasks_repeat_rule_check'
       and conrelid = 'public.task_board_tasks'::regclass
  ) then
    alter table public.task_board_tasks
      add constraint task_board_tasks_repeat_rule_check
      check (repeat_rule is null or repeat_rule in ('daily', 'weekdays', 'weekly', 'monthly'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'task_board_tasks_submitted_by_kind_check'
       and conrelid = 'public.task_board_tasks'::regclass
  ) then
    alter table public.task_board_tasks
      add constraint task_board_tasks_submitted_by_kind_check
      check (submitted_by_kind is null or submitted_by_kind in ('admin', 'team'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'task_board_tasks_repeat_interval_check'
       and conrelid = 'public.task_board_tasks'::regclass
  ) then
    alter table public.task_board_tasks
      add constraint task_board_tasks_repeat_interval_check
      check (repeat_interval between 1 and 52);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'task_board_tasks_repeat_source_fkey'
       and conrelid = 'public.task_board_tasks'::regclass
  ) then
    alter table public.task_board_tasks
      add constraint task_board_tasks_repeat_source_fkey
      foreign key (repeat_source_task_id) references public.task_board_tasks(id) on delete set null;
  end if;
end $$;

-- The review queue is read per board and is a small slice of the table.
create index if not exists task_board_tasks_review_idx
  on public.task_board_tasks (board_id, review_state)
  where review_state is not null;

-- A repeating task is found by the completion that raises its successor.
create index if not exists task_board_tasks_repeat_idx
  on public.task_board_tasks (board_id)
  where repeat_rule is not null;
