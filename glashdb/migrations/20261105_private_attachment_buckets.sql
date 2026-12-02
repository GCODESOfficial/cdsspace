-- 20261105_private_attachment_buckets.sql
--
-- Buckets that were public and had no reason to be.
--
-- A public bucket serves every object to anyone who has the URL, forever, with
-- no sign-in and no expiry. Four of ours were public while holding, or being
-- meant to hold, things that are nobody else's business. All four are empty
-- today, and the only code that touches one of them (team-documents, through
-- /api/protect-docs) already asks for a signed URL, which is what you do for a
-- private bucket: the flag was simply wrong.
--
-- A fifth bucket is created rather than changed. Chat attachments were written
-- into the public `media` bucket beside the marketing images, so a client's
-- contract or a design file stayed readable by anyone holding the link even
-- though the app serves those files through /api/chat/attachments, which
-- checks that the reader can see the conversation. New attachments go into
-- this private bucket instead, where that route is the only way in.
--
-- `media` itself stays public: it is the site's own images (851 works, 80
-- covers, 22 advertisements), which are meant to be seen by everyone.

update storage.buckets
   set public = false
 where id in ('team-documents', 'team-signatures', 'consultation-uploads', 'applications');

insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-attachments', 'chat-attachments', false, 52428800)
on conflict (id) do update set public = false;
