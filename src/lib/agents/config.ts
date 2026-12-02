/**
 * An agent's settings, which belong to whoever runs the business rather than
 * to whoever deployed it.
 *
 * Schedule, caps, autonomy and the instructions it writes under are all rows
 * in a table and all editable from the super admin screen. An agent whose
 * tone can only be corrected by an engineer is an agent nobody corrects.
 *
 * Every agent is off until somebody turns it on. That is deliberate: several
 * of these reach real companies and real clients, and the deploy that creates
 * them should not also start them.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

export type AgentConfig = {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  autonomy: "draft" | "act";
  schedule_minutes: number;
  per_run_limit: number;
  daily_limit: number;
  instructions: string;
  settings: Record<string, unknown>;
  last_run_at: string | null;
  last_status: string | null;
  last_summary: string | null;
};

const COLUMNS = `key, label, description, enabled, autonomy, schedule_minutes, per_run_limit,
  daily_limit, instructions, settings, last_run_at, last_status, last_summary`;

function shape(row: Record<string, unknown>): AgentConfig {
  return {
    ...row,
    enabled: Boolean(row.enabled),
    settings: (row.settings && typeof row.settings === "object" ? row.settings : {}) as Record<string, unknown>,
  } as AgentConfig;
}

/**
 * Writes any agent that does not exist yet, without touching one that does.
 *
 * Run on every read, so adding an agent in code is enough to make it appear
 * in the product. The `do nothing` is the important half: a deploy must never
 * reset a schedule somebody tuned or re-enable something they turned off.
 */
export async function ensureAgentsSeeded(definitions: Array<{
  key: string;
  label: string;
  description: string;
  defaults: {
    scheduleMinutes: number;
    perRunLimit: number;
    dailyLimit: number;
    autonomy: "draft" | "act";
    instructions: string;
    settings: Record<string, unknown>;
  };
}>) {
  for (const definition of definitions) {
    await glashQuery(
      `insert into public.agents
         (key, label, description, enabled, autonomy, schedule_minutes, per_run_limit, daily_limit, instructions, settings)
       values ($1, $2, $3, false, $4, $5, $6, $7, $8, $9::jsonb)
       on conflict (key) do update set
         label = excluded.label,
         description = excluded.description,
         updated_at = now()`,
      [
        definition.key,
        definition.label,
        definition.description,
        definition.defaults.autonomy,
        definition.defaults.scheduleMinutes,
        definition.defaults.perRunLimit,
        definition.defaults.dailyLimit,
        definition.defaults.instructions,
        JSON.stringify(definition.defaults.settings),
      ],
    );
  }

  // An agent taken out of the code must stay gone. Without this the next
  // seed puts its row back, and a retired agent that can be switched on
  // again is a way to send the same company the same email twice. The
  // ledger of what it did is keyed by text and survives, which is the part
  // worth keeping.
  const keys = definitions.map((definition) => definition.key);
  if (keys.length) {
    await glashQuery(`delete from public.agents where key <> all($1::text[])`, [keys]);
  }
}

export async function readAgentConfig(key: string): Promise<AgentConfig | null> {
  const row = await glashMaybeOne<Record<string, unknown>>(
    `select ${COLUMNS} from public.agents where key = $1`,
    [key],
  );
  return row ? shape(row) : null;
}

export async function listAgentConfigs(): Promise<AgentConfig[]> {
  const rows = await glashQuery<Record<string, unknown>>(`select ${COLUMNS} from public.agents order by key asc`);
  return rows.map(shape);
}

/** Bounds a number the admin typed, rather than trusting or rejecting it. */
function bounded(value: unknown, min: number, max: number, fallback: number): number {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(number, min), max);
}

/**
 * Saves what the super admin changed.
 *
 * Only the fields they are allowed to set, and every one of them clamped. The
 * caps are the spend ceiling and the blast radius at once, so a mistyped
 * daily limit must not become a thousand emails.
 */
export async function updateAgentConfig(key: string, patch: Record<string, unknown>): Promise<AgentConfig | null> {
  const current = await readAgentConfig(key);
  if (!current) return null;

  const enabled = typeof patch.enabled === "boolean" ? patch.enabled : current.enabled;
  const autonomy = patch.autonomy === "act" || patch.autonomy === "draft" ? patch.autonomy : current.autonomy;
  const scheduleMinutes = bounded(patch.schedule_minutes, 5, 10080, current.schedule_minutes);
  const perRunLimit = bounded(patch.per_run_limit, 1, 500, current.per_run_limit);
  const dailyLimit = bounded(patch.daily_limit, 1, 5000, current.daily_limit);
  const instructions = typeof patch.instructions === "string"
    ? patch.instructions.slice(0, 8000)
    : current.instructions;
  const settings = patch.settings && typeof patch.settings === "object"
    ? { ...current.settings, ...(patch.settings as Record<string, unknown>) }
    : current.settings;

  const row = await glashMaybeOne<Record<string, unknown>>(
    `update public.agents set
       enabled = $2, autonomy = $3, schedule_minutes = $4, per_run_limit = $5,
       daily_limit = $6, instructions = $7, settings = $8::jsonb, updated_at = now()
     where key = $1
     returning ${COLUMNS}`,
    [key, enabled, autonomy, scheduleMinutes, perRunLimit, dailyLimit, instructions, JSON.stringify(settings)],
  );
  return row ? shape(row) : null;
}

/**
 * Whether an agent is due.
 *
 * Due means enabled and quiet for longer than its own interval. The schedule
 * that calls this runs more often than any agent needs, so each one paces
 * itself rather than being paced by the cron.
 */
export function agentIsDue(config: AgentConfig, now = Date.now()): boolean {
  if (!config.enabled) return false;
  if (!config.last_run_at) return true;
  return now - new Date(config.last_run_at).getTime() >= config.schedule_minutes * 60_000;
}
