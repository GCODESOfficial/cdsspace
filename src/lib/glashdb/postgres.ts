import { Pool, types as pgTypes, type PoolClient, type QueryResultRow } from "pg";
import { getGlashDbDatabaseUrl, getGlashDbDirectUrl } from "@/lib/glashdb/env";

/**
 * A `date` column comes back as the text it is, not as a moment in time.
 *
 * By default the driver turns a `date` into a JS Date at local midnight. A
 * birth date of 1994-04-12 then becomes 1994-04-11T23:00:00Z here in Lagos,
 * so anything calling toISOString() on it celebrates the wrong day, and
 * String(value).slice(0, 10) gives "Tue Apr 12", which no "YYYY-MM-DD" parser
 * accepts. The birthday reminder returned null for every member because of
 * exactly that, and birthday-card.ts carries a hand-written workaround for
 * the same cause.
 *
 * A date with no time is a calendar date, not an instant, and it has no
 * timezone to be converted between. Handing it over as "1994-04-12" is both
 * the truthful answer and the one the rest of this codebase already assumes:
 * it slices and splits these values as text throughout, and casts ::text in
 * the queries where somebody remembered. This makes the ones that forgot
 * correct too.
 *
 * Timestamps are untouched. Those really are instants and the Date is right.
 */
const POSTGRES_DATE_OID = 1082;
pgTypes.setTypeParser(POSTGRES_DATE_OID, (value: string) => value);

declare global {
  var glashPostgresPool: Pool | undefined;
  var glashPostgresFallbackPool: Pool | undefined;
  var glashPostgresDirectUnavailableUntil: number | undefined;
}

function createPool(connectionString: string, max = 24) {
  return new Pool({
    connectionString,
    // Higher ceiling so bursts of concurrent requests don't queue behind a
    // small pool. GlashDB is remote, so connection setup is the expensive part.
    max,
    // Keep warm connections around longer to avoid paying the TCP+TLS+auth
    // handshake on every burst (this is the biggest per-request latency win
    // for a remote database). Five minutes covers the gaps between a mobile
    // user's taps, which used to land on a fresh, slow connection after 60s.
    idleTimeoutMillis: 300_000,
    // Neon may need more than eight seconds to wake a cold database. Keep this
    // above the observed cold-start time while retaining separate bounded
    // statement and query timeouts below.
    connectionTimeoutMillis: 20_000,
    // Prevent idle TCP connections from being silently dropped by the network,
    // which otherwise forces a slow reconnect on the next query.
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    // A single runaway query must never pin a pooled connection indefinitely.
    statement_timeout: 20_000,
    query_timeout: 25_000,
  });
}

// Reuse one pool per server instance in every environment (a fresh pool per
// module evaluation would leak connections and slow cold paths).
const directUrl = getGlashDbDirectUrl();
const databaseUrl = getGlashDbDatabaseUrl();

/**
 * An idle pooled connection can be dropped by the network at any time, and pg
 * reports that by emitting "error" on the pool. An EventEmitter "error" with
 * no listener is a thrown exception that nothing can catch, which takes the
 * whole process down: a dropped idle socket must never do that. The pool
 * discards the broken connection by itself, so noting it is all that is
 * needed.
 */
function guardPool(pool: Pool, label: string) {
  pool.on("error", (error) => {
    console.error(`[glashdb ${label} pool] idle connection error`, error instanceof Error ? error.message : error);
  });
  return pool;
}

export const glashPool = globalThis.glashPostgresPool ?? guardPool(createPool(directUrl), "direct");
globalThis.glashPostgresPool = glashPool;

const fallbackPool = directUrl === databaseUrl
  ? glashPool
  : (globalThis.glashPostgresFallbackPool ?? guardPool(createPool(databaseUrl, 16), "pooled"));
globalThis.glashPostgresFallbackPool = fallbackPool;

function isConnectionFailure(error: unknown) {
  const code = String((error as { code?: unknown } | null)?.code || "");
  // PostgreSQL class 08 is a connection exception. 53300 is the common
  // "too many connections" response from a direct endpoint, where retrying
  // through the pooled DATABASE_URL is exactly the safe recovery path.
  if (code.startsWith("08") || [
    "ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ECONNRESET", "EPIPE",
    "53300", "57P01", "57P02", "57P03",
  ].includes(code)) return true;

  // pg raises its own timeouts as a plain Error with no code at all: giving up
  // on `connectionTimeoutMillis`, and a client that was terminated while the
  // connection was still being established. These are the most common way a
  // cold or unreachable endpoint fails, so leaving them unclassified meant the
  // pooled fallback was never tried for exactly the case it exists for, and a
  // slow direct endpoint took sign-in down with it.
  const message = String((error as { message?: unknown } | null)?.message || "").toLowerCase();
  return message.includes("connection terminated due to connection timeout")
    || message.includes("timeout exceeded when trying to connect")
    || message.includes("connection terminated unexpectedly");
}

/**
 * Acquire a transaction-capable client without making authentication and
 * session handoffs depend solely on the direct database endpoint. The direct
 * endpoint can reject short connection bursts even while the pooled endpoint
 * remains healthy.
 */
export async function getGlashPoolClient(): Promise<PoolClient> {
  const now = Date.now();
  const directCoolingDown = directUrl !== databaseUrl
    && Number(globalThis.glashPostgresDirectUnavailableUntil || 0) > now;

  if (directCoolingDown) return fallbackPool.connect();

  try {
    return await glashPool.connect();
  } catch (error) {
    if (directUrl === databaseUrl || !isConnectionFailure(error)) throw error;
    globalThis.glashPostgresDirectUnavailableUntil = Date.now() + 60_000;
    return fallbackPool.connect();
  }
}

export async function glashQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const now = Date.now();
  const directCoolingDown = directUrl !== databaseUrl
    && Number(globalThis.glashPostgresDirectUnavailableUntil || 0) > now;

  if (directCoolingDown) {
    const result = await fallbackPool.query<T>(text, params);
    return result.rows;
  }

  try {
    const result = await glashPool.query<T>(text, params);
    return result.rows;
  } catch (error) {
    if (directUrl === databaseUrl || !isConnectionFailure(error)) throw error;
    // A stale/unresolvable DIRECT_URL must not take the whole application
    // offline. Prefer it again after a short cooldown, but serve requests from
    // the working pooled DATABASE_URL in the meantime.
    globalThis.glashPostgresDirectUnavailableUntil = Date.now() + 60_000;
    const result = await fallbackPool.query<T>(text, params);
    return result.rows;
  }
}

export async function glashMaybeOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await glashQuery<T>(text, params);
  return rows[0] ?? null;
}

export async function glashOne<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T> {
  const row = await glashMaybeOne<T>(text, params);
  if (!row) throw new Error("Expected one GlashDB row, received none.");
  return row;
}
