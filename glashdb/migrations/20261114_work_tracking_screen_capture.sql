-- Screen capture on company PCs, with a consent record and a weekly wipe.
--
-- The snapshot table has always had somewhere to put a screenshot; nothing
-- ever put one there, because work activity was heartbeats and what a member
-- typed. Capture is now a real thing the portal does, which makes three
-- further things necessary rather than optional.
--
-- One: it is off until it is deliberately turned on, per the settings row, so
-- nobody's screen is captured because a deploy went out.
--
-- Two: a member accepts the policy before anything is captured, and that
-- acceptance is kept with the version of the policy they read. An acceptance
-- is the lawful basis under the NDPR and the GDPR for anyone in Europe, and
-- it is also what makes a capture usable if the company ever acts on it. A new
-- policy version means everyone accepts again.
--
-- Three: images are wiped weekly, against the new week, rather than kept. They
-- exist to answer "is this person working on our work this week", which needs
-- days, not history. The reports built from them survive the wipe.

begin;

alter table public.team_work_tracking_settings
  -- Off until an admin turns it on.
  add column if not exists screenshots_enabled boolean not null default false,
  -- How often a frame is kept, in seconds. Ten minutes by default: often
  -- enough to show what someone is working on, rare enough not to be a film
  -- of their day.
  add column if not exists screenshot_interval_seconds integer not null default 600
    check (screenshot_interval_seconds between 60 and 3600),
  -- Bumping this makes every member read and accept the policy again.
  add column if not exists screenshot_policy_version text not null default 'v1',
  -- What members are told before they accept.
  add column if not exists screenshot_policy text;

create table if not exists public.team_work_tracking_consents (
  id uuid primary key default gen_random_uuid(),
  team_member_id uuid not null references public.team_members(id) on delete cascade,
  policy_version text not null,
  accepted_at timestamptz not null default now(),
  -- The browser that accepted, for a question about an acceptance later. No
  -- address is kept: it would be more personal data for no answer.
  user_agent text,
  -- Set when a member withdraws, so an acceptance is never quietly erased.
  withdrawn_at timestamptz,
  withdrawn_reason text
);

-- One standing acceptance per member per policy version.
create unique index if not exists team_work_tracking_consents_member_version
  on public.team_work_tracking_consents (team_member_id, policy_version)
  where withdrawn_at is null;

create index if not exists team_work_tracking_consents_member_idx
  on public.team_work_tracking_consents (team_member_id, accepted_at desc);

comment on table public.team_work_tracking_consents is
  'A member''s acceptance of the screen capture policy, by policy version. Capture does not run for a member without a standing acceptance.';

alter table public.team_work_tracking_consents enable row level security;
revoke all on public.team_work_tracking_consents from anon, authenticated;

alter table public.team_work_tracking_snapshots
  -- Which kind of evidence this row is: a heartbeat, or a captured frame.
  add column if not exists capture_kind text not null default 'heartbeat'
    check (capture_kind in ('heartbeat', 'screen')),
  -- What the member shared: a whole monitor, a window, a tab. Kept because a
  -- capture of one window says far less than a capture of the screen, and a
  -- reader should know which they are looking at.
  add column if not exists capture_surface text;

-- The purge worker asks one question: what is past its date and still has an
-- image?
create index if not exists team_work_tracking_snapshots_expiry_idx
  on public.team_work_tracking_snapshots (expires_at)
  where screenshot_storage_path is not null;

commit;
