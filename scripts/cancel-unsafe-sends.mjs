/**
 * Cancels queued proposal sends whose recipient is no longer trusted.
 *
 * A scheduled send keeps its own copy of the recipient in its payload, taken
 * when it was queued. Clearing the address on the proposal therefore disarms
 * nothing: two sends to a hosting root account and a privacy mailbox were
 * still due to go out at seven the next morning, after the proposals they
 * belong to had been emptied and the agent that queued them switched off.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apply = process.argv.includes("--apply");
const env = Object.fromEntries(readFileSync(path.join(root, ".env"), "utf8").split("\n")
  .filter((l) => /^[A-Z]/.test(l) && l.includes("="))
  .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const client = new pg.Client({
  connectionString: env.GLASHDB_DIRECT_URL || env.DIRECT_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
const say = (line) => console.error("CANCEL " + line);

const rows = await client.query(
  `select s.id::text, d.brand_name, d.recipient_email, s.payload->>'recipient_email' as queued
     from public.deal_scheduled_sends s join public.deal_proposals d on d.id = s.proposal_id
    where s.status = 'pending'`);

// A send is unsafe when the proposal no longer names that recipient, which is
// what happens after a bad address is cleared.
const unsafe = rows.rows.filter((row) => !row.recipient_email || row.recipient_email !== row.queued);
say(`pending: ${rows.rows.length}, no longer matching their proposal: ${unsafe.length}`);
for (const row of unsafe) say(`   ${row.brand_name}: queued to ${row.queued}, proposal now ${row.recipient_email || "empty"}`);

if (apply && unsafe.length) {
  await client.query(
    `update public.deal_scheduled_sends
        set status = 'cancelled',
            last_error = 'Cancelled: the recipient was corrected on the proposal after this was queued.',
            updated_at = now()
      where id = any($1::uuid[])`,
    [unsafe.map((row) => row.id)]);
  const left = await client.query(`select count(*)::int n from public.deal_scheduled_sends where status='pending'`);
  say(`cancelled ${unsafe.length}. pending now: ${left.rows[0].n}`);
} else if (!apply) {
  say("nothing written. re-run with --apply");
}
await client.end();
