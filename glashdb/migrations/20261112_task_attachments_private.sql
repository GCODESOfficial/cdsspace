-- Task documents were written to the public `media` bucket, so anyone holding
-- a link could read an "internal file" without signing in. New uploads go to
-- this private bucket, and /api/taskboard/attachment/[id] is the only way in:
-- it checks the reader can see the task before serving a byte.
insert into storage.buckets (id, name, public, file_size_limit)
values ('task-attachments', 'task-attachments', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;
