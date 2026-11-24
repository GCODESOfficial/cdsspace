/**
 * Running one agent, once.
 *
 * Everything that must be true of every agent lives here rather than in each
 * of them, because seven copies of a daily cap is six chances to get it
 * wrong.
 *
 * - An agent never runs twice at the same time. The schedule fires every few
 *   minutes and a slow run would otherwise overlap itself and send the same
 *   email twice.
 * - A run is recorded before the work starts, so an agent that crashes leaves
 *   a failed run rather than no trace at all.
 * - The budget is worked out once, from the per-run cap and whatever is left
 *   of today, and handed to the agent. An agent cannot exceed a cap it is
 *   never told the far side of.
 * - Everything done is written to the ledger, which is also what stops the
 *   next run doing it again.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { agentIsDue, readAgentConfig, type AgentConfig } from "@/lib/agents/config";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

/**
 * Longest a single agent run may take before it stops and hands back.
 *
 * Most agents are database work and finish in seconds. Research is not: one
 * company means reading a live website and asking a model about it, which
 * measures about half a minute, so how long this agent is allowed to keep
 * going is the only thing that decides how many companies get researched.
 * It therefore sets its own, bounded well under the route's own limit so a
 * long run still answers rather than being cut off.
 */
const RUN_BUDGET_MS = 90_000;
const MAX_RUN_BUDGET_MS = 240_000;

function budgetMsFor(config: AgentConfig): number {
  const seconds = Number(config.settings?.run_budget_seconds);
  if (!Number.isFinite(seconds)) return RUN_BUDGET_MS;
  return Math.min(Math.max(Math.round(seconds) * 1000, 30_000), MAX_RUN_BUDGET_MS);
}

/**
 * How long a run may be in flight before it is treated as dead.
 *
 * A process killed mid-run leaves a row saying 'running' for ever, and
 * without this the agent would never start again.
 */
const STALE_RUN_MINUTES = 30;

export type RunOutcome = {
  agent: string;
  ran: boolean;
  reason?: string;
  status?: "ok" | "error" | "skipped";
  examined?: number;
  acted?: number;
  summary?: string;
};

async function hasRunInFlight(key: string): Promise<boolean> {
  const row = await glashMaybeOne<{ id: string }>(
    `select id from public.agent_runs
      where agent_key = $1 and status = 'running'
        and started_at > now() - ($2 || ' minutes')::interval
      limit 1`,
    [key, String(STALE_RUN_MINUTES)],
  );
  return Boolean(row);
}

async function countActedToday(key: string, action?: string): Promise<number> {
  const row = await glashMaybeOne<{ n: number }>(
    `select count(*)::int as n from public.agent_actions
      where agent_key = $1
        and outcome in ('done', 'drafted')
        and created_at >= date_trunc('day', now())
        ${action ? "and action = $2" : ""}`,
    action ? [key, action] : [key],
  );
  return row?.n ?? 0;
}

async function alreadyActed(key: string, subjectType: string, subjectId: string, action: string): Promise<boolean> {
  const row = await glashMaybeOne<{ id: string }>(
    `select id from public.agent_actions
      where agent_key = $1 and subject_type = $2 and subject_id = $3 and action = $4
        and outcome in ('done', 'drafted')
      limit 1`,
    [key, subjectType, subjectId, action],
  );
  return Boolean(row);
}

async function recordActions(runId: string, key: string, actions: AgentAction[]) {
  for (const action of actions) {
    await glashQuery(
      `insert into public.agent_actions (run_id, agent_key, subject_type, subject_id, action, outcome, detail)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        runId,
        key,
        action.subjectType,
        String(action.subjectId).slice(0, 200),
        action.action.slice(0, 80),
        action.outcome,
        JSON.stringify(action.detail || {}),
      ],
    );
  }
}

/**
 * Runs one agent if it is due, or because somebody asked.
 *
 * `force` skips the schedule check and nothing else: the caps, the overlap
 * guard and the ledger all still apply, because "run now" is a request to
 * start early rather than permission to ignore the limits.
 */
export async function runAgent(
  definition: AgentDefinition,
  options: { force?: boolean; trigger?: string } = {},
): Promise<RunOutcome> {
  const config = await readAgentConfig(definition.key);
  if (!config) return { agent: definition.key, ran: false, reason: "This agent is not set up." };
  if (!config.enabled) return { agent: definition.key, ran: false, reason: "Turned off." };
  if (!options.force && !agentIsDue(config)) {
    return { agent: definition.key, ran: false, reason: "Not due yet." };
  }
  if (await hasRunInFlight(definition.key)) {
    return { agent: definition.key, ran: false, reason: "Already running." };
  }

  const doneToday = await countActedToday(definition.key);
  const remainingToday = Math.max(config.daily_limit - doneToday, 0);
  if (remainingToday <= 0) {
    await markFinished(definition.key, null, "skipped", `Daily limit of ${config.daily_limit} reached.`);
    return { agent: definition.key, ran: false, reason: "Daily limit reached.", status: "skipped" };
  }

  const run = await glashMaybeOne<{ id: string }>(
    `insert into public.agent_runs (agent_key, trigger) values ($1, $2) returning id`,
    [definition.key, options.trigger || "schedule"],
  );
  const runId = run?.id;
  if (!runId) return { agent: definition.key, ran: false, reason: "The run could not be started." };

  const deadline = Date.now() + budgetMsFor(config);
  const context: AgentContext = {
    config,
    budget: Math.min(config.per_run_limit, remainingToday),
    // Only an agent explicitly set to act may reach outside. Anything else
    // prepares the work and leaves it.
    mayAct: config.autonomy === "act",
    alreadyActed: (subjectType, subjectId, action) => alreadyActed(definition.key, subjectType, subjectId, action),
    actedToday: (action) => countActedToday(definition.key, action),
    outOfTime: () => Date.now() > deadline,
  };

  try {
    const result: AgentResult = await definition.run(context);
    await recordActions(runId, definition.key, result.actions);
    const acted = result.actions.filter((action) => action.outcome === "done" || action.outcome === "drafted").length;
    await glashQuery(
      `update public.agent_runs
          set finished_at = now(), status = 'ok', examined = $2, acted = $3, summary = $4, detail = $5::jsonb
        where id = $1`,
      [runId, result.examined, acted, result.summary.slice(0, 500), JSON.stringify(result.detail || {})],
    );
    await markFinished(definition.key, runId, "ok", result.summary);
    return {
      agent: definition.key,
      ran: true,
      status: "ok",
      examined: result.examined,
      acted,
      summary: result.summary,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The run failed.";
    await glashQuery(
      `update public.agent_runs set finished_at = now(), status = 'error', error = $2 where id = $1`,
      [runId, message.slice(0, 1000)],
    );
    await markFinished(definition.key, runId, "error", message);
    return { agent: definition.key, ran: true, status: "error", summary: message };
  }
}

async function markFinished(key: string, _runId: string | null, status: string, summary: string) {
  await glashQuery(
    `update public.agents set last_run_at = now(), last_status = $2, last_summary = $3, updated_at = now() where key = $1`,
    [key, status, summary.slice(0, 500)],
  );
}

export type AgentRunRow = {
  id: string;
  agent_key: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  examined: number;
  acted: number;
  summary: string;
  error: string | null;
  trigger: string;
};

/** Recent runs, for the screen that shows whether any of this is working. */
export async function listAgentRuns(input: { agentKey?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(Number(input.limit) || 30, 1), 200);
  if (input.agentKey) {
    return glashQuery<AgentRunRow>(
      `select id, agent_key, started_at, finished_at, status, examined, acted, summary, error, trigger
         from public.agent_runs where agent_key = $1 order by started_at desc limit $2`,
      [input.agentKey, limit],
    );
  }
  return glashQuery<AgentRunRow>(
    `select id, agent_key, started_at, finished_at, status, examined, acted, summary, error, trigger
       from public.agent_runs order by started_at desc limit $1`,
    [limit],
  );
}

/** What an agent has actually done lately, record by record. */
export async function listAgentActions(input: { agentKey?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200);
  if (input.agentKey) {
    return glashQuery(
      `select agent_key, subject_type, subject_id, action, outcome, detail, created_at
         from public.agent_actions where agent_key = $1 order by created_at desc limit $2`,
      [input.agentKey, limit],
    );
  }
  return glashQuery(
    `select agent_key, subject_type, subject_id, action, outcome, detail, created_at
       from public.agent_actions order by created_at desc limit $1`,
    [limit],
  );
}

export type { AgentConfig };
