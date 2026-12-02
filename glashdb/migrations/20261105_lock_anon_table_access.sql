-- 20261105_lock_anon_table_access.sql
--
-- Close the public key's way into 43 tables.
--
-- The browser key (NEXT_PUBLIC_GLASHDB_ANON_KEY) is published in every page we
-- serve, as it has to be. What kept it harmless was supposed to be row level
-- security. On 43 tables it was not: each carried a permissive policy whose
-- USING expression is literally `true`, for role anon, command ALL, and anon
-- also held insert, update and delete. Among them: the codes that bypass the
-- office geofence, the face-verification profiles, every time entry and leave
-- request, the work-tracking reports, the quotations and recorded inflows, and
-- the whole task board.
--
-- Nothing in the product needs that access. Browser queries do not reach the
-- database with the anon key at all: they post to /api/glashdb/query, which
-- checks the caller first and then runs the statement over the server's own
-- connection. The anon key is used for auth, storage and realtime only.
-- Server code reaches these tables as the table owner, which is not subject to
-- row level security, so removing anon's access changes no supported path.
--
-- Booking a consultation is unaffected and stays open to anyone: it is written
-- by POST /api/consultation, which runs server-side with its own rate limit
-- and upload gate, not by the browser writing to the table.
--
-- Two changes, in this order:
--
--   1. Revoke every table privilege from anon and authenticated on the 43.
--   2. Drop every permissive policy in this schema whose condition is `true`
--      and whose role is anon or public. Dropping a permissive policy can only
--      ever remove access, never widen it, and doing it everywhere means a
--      future GRANT cannot quietly reopen the same hole.

do $$
declare
  locked text[] := array[
    'admin_resource_versions','branding_words','consultation_requests','content_visual_assets',
    'finance_inflows','finance_quotation_items','finance_quotation_samples','finance_quotations',
    'project_activity_events','project_approvals','project_assignments','project_calendar_events',
    'project_documents','project_task_attachments','project_task_comments','project_tasks',
    'task_board_activity','task_board_attachments','task_board_lists','task_board_members',
    'task_board_task_assignees','task_board_tasks','task_boards',
    'team_attendance_exceptions','team_cdocs_activity','team_face_challenges','team_face_profiles',
    'team_face_verification_events','team_geofence_bypass_codes','team_leave_requests',
    'team_time_entries','team_time_events','team_time_profiles',
    'team_work_tracking_daily_reports','team_work_tracking_report_access_log',
    'team_work_tracking_report_comparisons','team_work_tracking_self_reports',
    'team_work_tracking_sessions','team_work_tracking_settings','team_work_tracking_snapshots',
    'team_work_tracking_weekly_reports','work_images','works'
  ];
  name text;
  policy record;
begin
  foreach name in array locked loop
    if to_regclass(format('public.%I', name)) is not null then
      execute format('revoke all privileges on public.%I from anon', name);
      execute format('revoke all privileges on public.%I from authenticated', name);
      -- Row level security stays on and now has nothing permissive behind it,
      -- so any role that is granted access later still starts from deny.
      execute format('alter table public.%I enable row level security', name);
    end if;
  end loop;

  for policy in
    select p.schemaname, p.tablename, p.policyname
      from pg_policies p
     where p.schemaname = 'public'
       and p.permissive = 'PERMISSIVE'
       and (p.roles::text like '%anon%' or p.roles::text = '{public}')
       and (p.qual is null or btrim(lower(p.qual)) = 'true')
  loop
    execute format('drop policy if exists %I on public.%I', policy.policyname, policy.tablename);
  end loop;
end $$;

-- Future tables must not inherit the old habit.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on tables from authenticated;
