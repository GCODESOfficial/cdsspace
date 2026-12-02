import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { REGISTRIES, registryCatalogue } from "@/lib/prospect-registries";
import { runRegistryImport } from "@/lib/prospect-import";

/**
 * Company intake that keeps going on its own.
 *
 * Importing used to be a click per slice: a person sat on the page pressing
 * Continue, once per source, to walk a directory of millions. Starting an
 * inflow records a run instead, and the server keeps pulling from every ready
 * source in turn until someone stops it.
 *
 * Sources are taken round robin, least recently read first, so no single
 * register monopolises the run and the directories, which carry the websites
 * and phone numbers research works from, are always being read too.
 */

/** Slices per source per pass. Small, so a sweep always answers in time. */
const SLICES_PER_SOURCE = 2;
const SOURCES_PER_SWEEP = 2;

/**
 * The longest one inflow run may last.
 *
 * Directories that bill per request would otherwise keep spending for days
 * from a single press. Twelve hours is a full working day of intake; after
 * that it stops by itself and is started again deliberately.
 */
const MAX_RUN_HOURS = 12;
const SWEEP_EVERY_MS = 30_000;

declare global {
  var cdsProspectIntakeSweepAt: number | undefined;
  var cdsProspectIntakeSweepRunning: boolean | undefined;
}

export const INTAKE_RUN_MAX_HOURS = MAX_RUN_HOURS;

export type IntakeRun = {
  id: string;
  startedBy: string;
  startedByName: string | null;
  status: "running" | "stopped" | "finished";
  startedAt: string;
  endsAt: string;
  lastPassAt: string | null;
  lastSourceKey: string | null;
  lastNote: string | null;
  createdTotal: number;
  mergedTotal: number;
  lastError: string | null;
};

type RunRow = {
  id: string; started_by: string; started_by_name: string | null; status: string;
  started_at: string; last_pass_at: string | null; last_source_key: string | null; last_note: string | null;
  created_total: number; merged_total: number; last_error: string | null;
};

const COLUMNS = "id::text, started_by, started_by_name, status, started_at::text, last_pass_at::text, last_source_key, last_note, created_total, merged_total, last_error";

function mapped(row: RunRow): IntakeRun {
  return {
    id: row.id,
    startedBy: row.started_by,
    startedByName: row.started_by_name,
    status: row.status === "stopped" || row.status === "finished" ? row.status : "running",
    startedAt: row.started_at,
    endsAt: new Date(new Date(row.started_at).getTime() + MAX_RUN_HOURS * 60 * 60 * 1000).toISOString(),
    lastPassAt: row.last_pass_at,
    lastSourceKey: row.last_source_key,
    lastNote: row.last_note,
    createdTotal: Number(row.created_total || 0),
    mergedTotal: Number(row.merged_total || 0),
    lastError: row.last_error,
  };
}

/** Closes a run that has reached its limit, so nothing keeps pulling unattended. */
export async function expireOverrunningIntakeRuns() {
  const rows = await glashQuery<{ id: string }>(
    `update public.prospect_intake_runs
        set status = 'finished', stopped_at = now(),
            stopped_reason = 'it reached the ' || $1 || ' hour limit for one run'
      where status = 'running' and started_at < now() - ($1 || ' hours')::interval
      returning id::text`,
    [String(MAX_RUN_HOURS)],
  ).catch(() => []);
  return rows.length;
}

export async function activeIntakeRun() {
  await expireOverrunningIntakeRuns();
  const row = await glashMaybeOne<RunRow>(
    `select ${COLUMNS} from public.prospect_intake_runs where status = 'running' limit 1`,
  ).catch(() => null);
  return row ? mapped(row) : null;
}

export async function startIntakeRun(input: { actorKey: string; actorName?: string | null }) {
  const existing = await activeIntakeRun();
  if (existing) return existing;
  const row = await glashMaybeOne<RunRow>(
    `insert into public.prospect_intake_runs (started_by, started_by_name)
     values ($1,$2)
     on conflict do nothing
     returning ${COLUMNS}`,
    [input.actorKey, input.actorName || null],
  );
  // A race against another admin pressing start at the same moment ends with
  // one run, which is the point of the single-active index.
  return row ? mapped(row) : await activeIntakeRun();
}

export async function stopIntakeRun(input: { actorKey?: string | null; reason: string }) {
  const rows = await glashQuery<{ id: string }>(
    `update public.prospect_intake_runs
        set status = 'stopped', stopped_at = now(), stopped_reason = $2
      where status = 'running' and ($1::text is null or started_by = $1)
      returning id::text`,
    [input.actorKey || null, input.reason.slice(0, 200)],
  ).catch(() => []);
  return rows.length;
}

/**
 * The sources an unattended run may read.
 *
 * A source needing a key it has not been given, or a real browser, is left to
 * be run by hand: a run that kept failing on them would spend its passes
 * learning the same thing over and over.
 */
function eligibleSourceKeys() {
  const ready = new Set(
    registryCatalogue()
      .filter((source) => source.ready && !source.needsBrowser)
      .map((source) => source.key),
  );
  return REGISTRIES.filter((source) => ready.has(source.key)).map((source) => source.key);
}

/**
 * Which sources to read next: those never read yet first, then the ones read
 * longest ago. A source already read to the end is skipped entirely.
 */
async function nextSources(limit: number) {
  const eligible = eligibleSourceKeys();
  if (!eligible.length) return [];
  const rows = await glashQuery<{ registry_key: string; exhausted: boolean; last_run_at: string | null }>(
    `select distinct on (registry_key) registry_key, exhausted, last_run_at::text
       from public.prospect_import_batches
      where registry_key = any($1::text[])
      order by registry_key, created_at desc`,
    [eligible],
  ).catch(() => []);
  const seen = new Map(rows.map((row) => [row.registry_key, row]));
  return eligible
    .filter((key) => !seen.get(key)?.exhausted)
    .sort((left, right) => {
      const a = seen.get(left)?.last_run_at;
      const b = seen.get(right)?.last_run_at;
      if (!a && !b) return 0;
      if (!a) return -1;
      if (!b) return 1;
      return a.localeCompare(b);
    })
    .slice(0, limit);
}

/**
 * Moves an active inflow along. Safe to call from anywhere and often: it does
 * a little work, or nothing at all when no run is active.
 */
export async function advanceIntakeRun(options: { sources?: number; budgetMs?: number } = {}) {
  const run = await activeIntakeRun();
  if (!run) return { ran: false as const };

  const take = Math.max(1, Math.min(options.sources ?? SOURCES_PER_SWEEP, 6));
  const deadline = Date.now() + Math.max(5_000, options.budgetMs ?? 90_000);
  const sources = await nextSources(take);

  if (!sources.length) {
    await glashQuery(
      `update public.prospect_intake_runs
          set status = 'finished', stopped_at = now(), stopped_reason = 'every source has been read to the end'
        where id = $1::uuid`,
      [run.id],
    ).catch(() => []);
    return { ran: true as const, created: 0, merged: 0, finished: true };
  }

  let created = 0;
  let merged = 0;
  let lastKey: string | null = null;
  let lastNote: string | null = null;
  let error: string | null = null;

  for (const key of sources) {
    if (Date.now() >= deadline) break;
    try {
      const result = await runRegistryImport({ registryKey: key, actor: run.startedBy, slices: SLICES_PER_SOURCE });
      created += result.created;
      merged += result.merged;
      lastKey = key;
      lastNote = result.notes.slice(-1)[0] || null;
    } catch (failure) {
      // One source refusing is normal: a register rate limits, a directory is
      // briefly down. It is recorded and the run moves to the next source
      // rather than stopping the whole inflow.
      error = failure instanceof Error ? failure.message : "A source could not be read.";
      lastKey = key;
    }
  }

  await glashQuery(
    `update public.prospect_intake_runs
        set created_total = created_total + $2, merged_total = merged_total + $3,
            last_pass_at = now(), last_source_key = coalesce($4, last_source_key),
            last_note = $5, last_error = $6
      where id = $1::uuid`,
    [run.id, created, merged, lastKey, lastNote, error],
  ).catch(() => []);

  return { ran: true as const, created, merged, error };
}

/**
 * The platform's own heartbeat. Ordinary admin traffic nudges an active inflow
 * along, so companies keep arriving without depending on an external
 * scheduler, exactly as research does.
 */
export async function sweepIntakeIfDue() {
  const now = Date.now();
  if (globalThis.cdsProspectIntakeSweepRunning) return null;
  if (globalThis.cdsProspectIntakeSweepAt && now - globalThis.cdsProspectIntakeSweepAt < SWEEP_EVERY_MS) return null;
  globalThis.cdsProspectIntakeSweepAt = now;
  globalThis.cdsProspectIntakeSweepRunning = true;
  try {
    return await advanceIntakeRun({ sources: 1, budgetMs: 45_000 });
  } catch (error) {
    console.error("[prospect-intake] sweep failed", error);
    return null;
  } finally {
    globalThis.cdsProspectIntakeSweepRunning = false;
  }
}
