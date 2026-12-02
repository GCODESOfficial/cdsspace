-- 20261126_agents.sql
--
-- The agents that keep the pipeline moving when nobody is at a desk.
--
-- Seven of them, each owning one step: find companies, verify them, confirm a
-- way to reach them, put them on the checklist, write and send the proposal,
-- follow it up, and chase the deals that have gone quiet. They hand over by
-- leaving the record in a state the next one looks for, rather than by
-- passing messages. A queue can lose an item or deliver it twice; a company
-- row either has a confirmed address or it does not, and whichever agent
-- wakes up next can see which.
--
-- Three tables, and each earns its place.
--
-- `agents` is the control surface. Every agent is off until somebody turns it
-- on, and each carries its own schedule, its own caps, and instructions the
-- super admin can rewrite without a deploy. An agent that cannot be corrected
-- from the product is one that has to be argued with through an engineer.
--
-- `agent_runs` is what happened. Without it, an agent that quietly stopped
-- three weeks ago looks exactly like one with nothing to do.
--
-- `agent_actions` is what was done, to which record, and whether it worked.
-- It is also the thing that makes running every ten minutes safe: before an
-- agent emails a company it asks whether it has already done so, and the
-- answer is a row here rather than a guess.

create table if not exists public.agents (
  key text primary key,
  label text not null,
  description text not null default '',

  -- Off until somebody decides otherwise. An agent that starts emailing real
  -- companies the moment it is deployed is not a feature.
  enabled boolean not null default false,
  -- 'draft' prepares the work and leaves it for a person. 'act' completes it.
  -- The distinction only matters for the agents that reach outside.
  autonomy text not null default 'draft' check (autonomy in ('draft', 'act')),

  -- How often it may run, and how much it may do when it does. Both are caps
  -- on spend as much as on behaviour.
  schedule_minutes integer not null default 60 check (schedule_minutes between 5 and 10080),
  per_run_limit integer not null default 10 check (per_run_limit between 1 and 500),
  daily_limit integer not null default 50 check (daily_limit between 1 and 5000),

  -- What the super admin tells this agent, in their own words. Carried into
  -- the writing the agent does, so tone and emphasis are corrected here
  -- rather than in a deploy.
  instructions text not null default '',
  -- Anything agent-specific: the countries to source from, how many follow
  -- ups, how long before a deal counts as gone quiet.
  settings jsonb not null default '{}'::jsonb,

  last_run_at timestamptz,
  last_status text,
  last_summary text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  agent_key text not null references public.agents (key) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'error', 'skipped')),
  -- How many records it looked at, and how many it actually did something to.
  -- The gap between the two is usually the interesting number.
  examined integer not null default 0,
  acted integer not null default 0,
  summary text not null default '',
  detail jsonb not null default '{}'::jsonb,
  error text,
  -- Who or what started it: the schedule, or an admin pressing run.
  trigger text not null default 'schedule'
);

create index if not exists agent_runs_agent_idx on public.agent_runs (agent_key, started_at desc);

create table if not exists public.agent_actions (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references public.agent_runs (id) on delete set null,
  agent_key text not null,
  -- What was acted on: 'client', 'prospect_company', 'deal_prospect',
  -- 'deal_proposal'. Kept as text because an agent may one day work on
  -- something that does not exist yet.
  subject_type text not null,
  subject_id text not null,
  -- What was done: 'welcomed', 'sourced', 'verified', 'promoted',
  -- 'address_confirmed', 'proposal_sent', 'followed_up', 'reminded'.
  action text not null,
  outcome text not null default 'done' check (outcome in ('done', 'skipped', 'failed', 'drafted')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- The index that makes running every ten minutes safe. An agent asks whether
-- it has already acted on a record before acting again, and this is what
-- answers in constant time.
create index if not exists agent_actions_subject_idx
  on public.agent_actions (agent_key, subject_type, subject_id, action);
create index if not exists agent_actions_recent_idx
  on public.agent_actions (agent_key, created_at desc);

alter table public.agents enable row level security;
alter table public.agent_runs enable row level security;
alter table public.agent_actions enable row level security;

comment on table public.agents is
  'One row per agent. The super admin edits schedule, caps, autonomy and instructions here; nothing runs until enabled is true.';
comment on table public.agent_actions is
  'What each agent did, to which record. Also the duplicate guard: an agent checks here before acting twice on the same subject.';
