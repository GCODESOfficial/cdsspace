/**
 * Retitles the sender in copy that was already written.
 *
 * The sign-off is generated from CDS_SENDER, so changing it in code fixes
 * every email written from now on. It does not touch the ones already
 * drafted: those carry the old title inside their saved text and would go out
 * with it. This rewrites exactly that string and nothing else.
 *
 *   node scripts/update-sender-title.mjs [--apply]
 */
import "dotenv/config";
import pg from "pg";

const OLD = "Founder and CEO, CDS Space";
const NEW = "MD, CDS Space";
const APPLY = process.argv.includes("--apply");

const client = new pg.Client({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();

const targets = [
  { table: "prospect_companies", column: "outreach_email" },
  { table: "deal_prospects", column: "research_brief" },
];

for (const target of targets) {
  const { rows } = await client.query(
    `select count(*)::int n from public.${target.table} where ${target.column} like $1`,
    [`%${OLD}%`],
  );
  console.log(`${target.table}.${target.column}: ${rows[0].n} carrying the old title`);
  if (!APPLY || !rows[0].n) continue;
  const result = await client.query(
    `update public.${target.table}
        set ${target.column} = replace(${target.column}, $1, $2)
      where ${target.column} like $3`,
    [OLD, NEW, `%${OLD}%`],
  );
  console.log(`  updated ${result.rowCount}`);
}

const left = await client.query(
  `select (select count(*) from public.prospect_companies where outreach_email like $1)
        + (select count(*) from public.deal_prospects where research_brief like $1) as n`,
  [`%${OLD}%`],
);
console.log(`${APPLY ? "remaining" : "would remain"} with the old title: ${left.rows[0].n}`);
await client.end();
