/**
 * Removes the domain-administration mailboxes that were stored as company
 * contacts.
 *
 * namehost@worldnic.com was the recorded way to reach fifty-nine companies and
 * had become the send-to address on Berkshire Hathaway. The finder no longer
 * accepts them, which stops it happening again and does nothing about the rows
 * already written.
 *
 * The rule is not restated here. It is imported from the module the running
 * product uses, so the cleanup and the live check can never disagree about
 * what counts.
 *
 * Usage: node scripts/clear-infrastructure-emails.mjs [--apply]
 * Without --apply it reports what it would change and writes nothing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createJiti } from "jiti";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, {
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
});
const { isInfrastructureMailbox } = await jiti.import("@/lib/email-infrastructure");

const apply = process.argv.includes("--apply");

function databaseUrl() {
  const text = readFileSync(path.join(root, ".env"), "utf8");
  const env = Object.fromEntries(text.split("\n")
    .filter((line) => /^[A-Z]/.test(line) && line.includes("="))
    .map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^["']|["']$/g, "")];
    }));
  const url = env.GLASHDB_DIRECT_URL || env.DIRECT_URL || env.GLASHDB_DATABASE_URL || env.DATABASE_URL;
  if (!url) throw new Error("No database URL in .env");
  return url;
}

const client = new pg.Client({ connectionString: databaseUrl(), ssl: { rejectUnauthorized: false } });
await client.connect();
const target = await client.query("select current_database() as db");
console.log(`Database: ${target.rows[0].db}`);
console.log(apply ? "Mode: applying changes" : "Mode: dry run, nothing will be written");

// 1. The address lists on company rows.
const companies = await client.query(
  `select id, emails from public.prospect_companies
    where jsonb_typeof(emails) = 'array' and jsonb_array_length(emails) > 0`,
);
let companiesChanged = 0;
let entriesRemoved = 0;
const removedCounts = new Map();
for (const row of companies.rows) {
  const before = row.emails;
  const after = before.filter((entry) => !isInfrastructureMailbox(entry?.email || ""));
  if (after.length === before.length) continue;
  for (const entry of before) {
    const address = String(entry?.email || "").toLowerCase();
    if (!isInfrastructureMailbox(address)) continue;
    removedCounts.set(address, (removedCounts.get(address) || 0) + 1);
    entriesRemoved += 1;
  }
  companiesChanged += 1;
  if (apply) {
    await client.query("update public.prospect_companies set emails = $2::jsonb where id = $1",
      [row.id, JSON.stringify(after)]);
  }
}

// 2. The single address outreach actually sends to.
const sendTo = [
  { table: "deal_prospects", column: "email" },
  { table: "prospect_companies", column: "outreach_email" },
];
const cleared = [];
for (const place of sendTo) {
  const rows = await client.query(
    `select id, ${place.column} as address from public.${place.table} where ${place.column} is not null and ${place.column} <> ''`,
  );
  for (const row of rows.rows) {
    if (!isInfrastructureMailbox(row.address)) continue;
    cleared.push({ ...place, id: row.id, address: row.address });
    if (apply) {
      await client.query(`update public.${place.table} set ${place.column} = null where id = $1`, [row.id]);
    }
  }
}

console.log(`\nCompany address lists: ${entriesRemoved} entries on ${companiesChanged} companies`);
for (const [address, count] of [...removedCounts].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
  console.log(`  ${String(count).padStart(4)}  ${address}`);
}
console.log(`\nSend-to addresses cleared: ${cleared.length}`);
for (const entry of cleared) console.log(`  ${entry.table}.${entry.column}  ${entry.address}  ${entry.id}`);
if (!apply) console.log("\nNothing was written. Re-run with --apply.");
await client.end();
