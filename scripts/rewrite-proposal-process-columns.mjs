/**
 * Rewrites "The Problem" and "The Payoff" columns on existing proposals.
 *
 * Those two columns were taking a stock list of seven agency phrases, so every
 * proposal showed a client the same problems and the same benefits. The five
 * middle steps are the method and stay as they are; these two are the client's
 * own and are rewritten from each proposal's existing argument.
 *
 *   node scripts/rewrite-proposal-process-columns.mjs [--apply] [--all]
 *
 * By default only proposals still carrying the stock list are rewritten;
 * --all rewrites every proposal.
 */
import "dotenv/config";
import path from "node:path";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { createJiti } from "jiti";

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "rewrite-proposal-process-columns.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { normalizeDeck, PROCESS_PROBLEMS, PROCESS_PAYOFF } = await jiti.import("../src/lib/proposal-deck.ts");
const { writeProcessColumns } = await jiti.import("../src/lib/proposal-process-columns.ts");

const APPLY = process.argv.includes("--apply");
const ALL = process.argv.includes("--all");
const CANNED = new Set([...PROCESS_PROBLEMS, ...PROCESS_PAYOFF].map((entry) => entry.toLowerCase()));

const client = new pg.Client({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();

const { rows } = await client.query(
  `select id::text, brand_name, focus_area, title, deck from public.deal_proposals where deck is not null order by updated_at desc`,
);

let rewritten = 0;
let skipped = 0;

for (const row of rows) {
  const deck = normalizeDeck(row.deck, { brandName: row.brand_name, focusArea: row.focus_area, title: row.title });
  const columns = [...(deck.process.problems || []), ...(deck.process.payoff || [])];
  const stock = columns.filter((entry) => CANNED.has(String(entry).toLowerCase())).length;
  if (!ALL && stock === 0) {
    console.log(`already specific: ${row.brand_name}`);
    skipped += 1;
    continue;
  }

  const written = await writeProcessColumns({ brandName: row.brand_name, focusArea: row.focus_area || "", deck }).catch(() => null);
  if (!written) {
    console.log(`could not rewrite, left as it was: ${row.brand_name}`);
    skipped += 1;
    continue;
  }

  deck.process.problems = written.problems;
  deck.process.payoff = written.payoff;
  rewritten += 1;
  console.log(`\n${row.brand_name}\n  problem: ${written.problems.join(" | ")}\n  payoff:  ${written.payoff.join(" | ")}`);

  if (APPLY) {
    await client.query(
      `update public.deal_proposals set deck = $2::jsonb, updated_at = now() where id = $1::uuid`,
      [row.id, JSON.stringify(deck)],
    );
  }
}

console.log(`\ndone: ${rewritten} ${APPLY ? "rewritten" : "would be rewritten"}, ${skipped} left alone`);
await client.end();
