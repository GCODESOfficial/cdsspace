-- Deleting a team member could never succeed once they had replied on a leave
-- request: the sender foreign key is ON DELETE SET NULL, while this check
-- required a team member's message to keep its sender, so the delete failed
-- with a constraint error. The message keeps the person's name in sender_label,
-- and the app always sets the sender when it writes one, so the check only ever
-- did harm.
alter table public.team_leave_clarification_messages
  drop constraint if exists team_leave_clarification_messages_check;
