/**
 * Keeping what was deleted.
 *
 * A client or a team member who is deleted has to actually go from the working
 * product: out of the lists, out of the pickers, and without access. Marking a
 * row as hidden and leaving it in place is how a "deleted" person keeps
 * turning up in a report a year later.
 *
 * The record itself is still wanted after that, and usually at the worst
 * moment: a dispute about work that was done, a payroll question, an audit, or
 * the ordinary case of the wrong person being deleted on a Friday afternoon.
 * So the whole row is copied into a cold archive first, and only then deleted
 * for real.
 *
 * The archive is written at the moment of deletion and read by nobody in the
 * normal run of the product. If the copy cannot be written, the delete does
 * not happen: a deletion we cannot undo is not something to do quietly because
 * an insert failed.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

export type ArchiveInput = {
  /** The table the row lives in, unqualified: "clients", "team_members". */
  table: string;
  /** Primary keys to archive and then delete. */
  ids: string[];
  /** Who asked for the deletion. */
  actor?: string | null;
  reason?: string;
  /** Columns to read a human label from, for searching the archive later. */
  labelColumns?: string[];
  /** Other tables holding rows that belong to this record, archived with it. */
  related?: Array<{ table: string; column: string }>;
};

/**
 * The tables this may archive from, named one by one.
 *
 * Table names reach the query as text rather than as parameters, because SQL
 * has no parameter for an identifier. A shape check would be enough to stop
 * the injection, but not enough to stop the mistake underneath it: a shape
 * check happily accepts pg_shadow, so a caller that one day passed a value
 * from a request could copy any table in the database into the archive. The
 * list is short, it is known in advance, and nothing is lost by writing it
 * down.
 */
const ARCHIVABLE = new Set([
  "clients",
  "team_members",
  "team_payroll_entries",
  "team_device_sessions",
  "deal_prospects",
  "prospect_companies",
  "deal_proposals",
  // The three that cascade away with a proposal: its history, who opened it,
  // and what was still due to go out. Deleting a proposal used to destroy all
  // three without a copy.
  "deal_proposal_events",
  "deal_proposal_views",
  "deal_scheduled_sends",
]);

/** Columns are not user-supplied either, so they keep the shape check. */
const SAFE_NAME = /^[a-z_][a-z0-9_]*$/;

function assertArchivableTable(name: string): string {
  if (!ARCHIVABLE.has(name)) {
    throw new Error(`"${name}" is not a table this archives. Add it to ARCHIVABLE if it should be.`);
  }
  return name;
}

function assertSafeName(name: string, what: string): string {
  if (!SAFE_NAME.test(name)) throw new Error(`Unsafe ${what} name.`);
  return name;
}

/**
 * What the archive must not keep.
 *
 * The record is copied whole so that nothing depends on which columns existed
 * at the time, and for team_members "whole" includes the password hash, its
 * salt, the live session token and the invite token. None of that is wanted
 * here. The archive exists to answer questions about work and payment long
 * after someone has gone, and a credential sitting in a cold table is only
 * ever a way in: it is read by nothing today, and the day somebody adds a
 * restore screen is the day it becomes exposure.
 *
 * Nothing is lost that should be kept. An account put back from the archive
 * should be given a fresh password rather than silently regain the old one,
 * and its old sessions should stay dead.
 */
const SECRET_COLUMN = /(password|secret|salt|token|api_key|private_key|otp|hash)/i;

/** Columns that match by name but hold no credential. */
const NOT_A_SECRET = new Set(["password_changed_at", "password_updated_at", "token_count", "hash_algorithm"]);

function redactSecrets(record: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!NOT_A_SECRET.has(key) && SECRET_COLUMN.test(key) && value !== null && value !== undefined) {
      // Kept as a marker so a reader knows the column existed and held
      // something, without the something.
      safe[key] = "[removed before archiving]";
      continue;
    }
    safe[key] = value;
  }
  return safe;
}

/**
 * Copies rows into the archive. Returns how many were stored.
 *
 * Call this immediately before the delete and let it throw: the caller must
 * not delete anything if this did not succeed.
 */
export async function archiveRecords(input: ArchiveInput): Promise<number> {
  const table = assertArchivableTable(input.table);
  const ids = Array.from(new Set(input.ids.map((id) => String(id || "").trim()).filter(Boolean)));
  if (!ids.length) return 0;

  const labelColumns = (input.labelColumns || ["full_name", "name", "email", "company_name", "title"])
    .map((column) => assertSafeName(column, "column"));
  const related = (input.related || []).map((entry) => ({
    table: assertArchivableTable(entry.table),
    column: assertSafeName(entry.column, "column"),
  }));

  let stored = 0;
  for (const id of ids) {
    const row = await glashMaybeOne<{ record: Record<string, unknown> }>(
      `select to_jsonb(t) as record from public.${table} t where t.id::text = $1`,
      [id],
    );
    // Already gone: there is nothing to keep, and nothing to delete either.
    if (!row?.record) continue;

    const relatedRows: Record<string, unknown[]> = {};
    for (const entry of related) {
      try {
        const rows = await glashQuery<{ record: Record<string, unknown> }>(
          `select to_jsonb(t) as record from public.${entry.table} t where t.${entry.column}::text = $1 limit 2000`,
          [id],
        );
        if (rows.length) relatedRows[entry.table] = rows.map((item) => redactSecrets(item.record));
      } catch (error) {
        // A related table that has since been renamed or dropped must not stop
        // the deletion: the record itself is what has to be kept, and blocking
        // every delete over a stale side table would be the worse failure.
        relatedRows[`${entry.table}__unavailable`] = [
          { error: error instanceof Error ? error.message : "could not be read" },
        ];
      }
    }

    const record = redactSecrets(row.record as Record<string, unknown>);
    const label = labelColumns
      .map((column) => record[column])
      .find((value) => typeof value === "string" && value.trim());

    await glashQuery(
      `insert into public.deleted_records (source_table, source_id, record, related, label, deleted_by, reason)
       values ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7)`,
      [
        table,
        id,
        JSON.stringify(record),
        Object.keys(relatedRows).length ? JSON.stringify(relatedRows) : null,
        typeof label === "string" ? label.slice(0, 300) : null,
        input.actor?.slice(0, 200) || null,
        input.reason?.slice(0, 500) || null,
      ],
    );
    stored += 1;
  }
  return stored;
}

export type ArchivedRecord = {
  id: string;
  source_table: string;
  source_id: string;
  label: string | null;
  deleted_by: string | null;
  reason: string | null;
  deleted_at: string;
  restored_at: string | null;
};

/** What has been deleted, newest first, for an administrator looking. */
export async function listArchivedRecords(input: {
  table?: string;
  search?: string;
  limit?: number;
}): Promise<ArchivedRecord[]> {
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200);
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (input.table) {
    values.push(assertArchivableTable(input.table));
    conditions.push(`source_table = $${values.length}`);
  }
  if (input.search?.trim()) {
    values.push(`%${input.search.trim().toLowerCase()}%`);
    conditions.push(`lower(coalesce(label, '')) like $${values.length}`);
  }
  values.push(limit);
  return glashQuery<ArchivedRecord>(
    `select id, source_table, source_id, label, deleted_by, reason, deleted_at, restored_at
       from public.deleted_records
      ${conditions.length ? `where ${conditions.join(" and ")}` : ""}
      order by deleted_at desc
      limit $${values.length}`,
    values,
  );
}

/** The whole stored row, for reading or putting back by hand. */
export async function readArchivedRecord(id: string) {
  return glashMaybeOne<{
    source_table: string;
    source_id: string;
    record: Record<string, unknown>;
    related: Record<string, unknown[]> | null;
    restored_at: string | null;
  }>(
    `select source_table, source_id, record, related, restored_at
       from public.deleted_records where id = $1`,
    [id],
  );
}
