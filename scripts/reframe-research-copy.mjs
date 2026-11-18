/**
 * Rewrites stored research so it argues from what a company stands to gain.
 *
 * The prompts now ask for the opportunity rather than the fault, which only
 * affects research done from here on. Everything already researched still
 * carries copy written as a list of shortcomings, and that copy is what a
 * proposal is drafted from, so a proposal raised against one of those records
 * still opens by telling the company its work is poor.
 *
 * The original is copied into research_copy_original before anything is
 * changed, so a row can be put back exactly as it was and so a second run
 * skips what it has already done. Nothing is written without --apply.
 *
 *   node scripts/reframe-research-copy.mjs --scope checklist
 *   node scripts/reframe-research-copy.mjs --scope checklist --apply
 *   node scripts/reframe-research-copy.mjs --scope all --limit 200 --apply
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { createJiti } from "jiti";

const APPLY = process.argv.includes("--apply");
const scopeAt = process.argv.indexOf("--scope");
const SCOPE = scopeAt > -1 ? process.argv[scopeAt + 1] : "checklist";
const limitAt = process.argv.indexOf("--limit");
const LIMIT = limitAt > -1 ? Number(process.argv[limitAt + 1]) : (SCOPE === "checklist" ? 500 : 100);

if (!["checklist", "all"].includes(SCOPE)) {
  console.error(`Unknown scope "${SCOPE}". Use checklist or all.`);
  process.exit(1);
}

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "reframe-research-copy.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { reframeResearchCopy, readsAsAnAudit } = await jiti.import("../src/lib/research-copy-reframe.ts");

const url = process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL
  || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("No database URL found in the environment.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();

// Only rows that have research and have not already been rewritten. The
// checklist scope is everything a proposal could be raised against today.
const where = SCOPE === "checklist"
  ? "c.prospect_id is not null"
  : "true";
const { rows } = await client.query(
  `select c.id, c.company_name, c.pain_points, c.how_we_help, c.outreach_angle
     from public.prospect_companies c
    where ${where}
      and c.research_copy_original is null
      and jsonb_array_length(coalesce(c.pain_points, '[]'::jsonb)) > 0
    order by c.updated_at desc
    limit $1`,
  [LIMIT],
);

console.log(`${APPLY ? "Rewriting" : "Reading (no changes will be saved)"}: ${rows.length} companies, scope ${SCOPE}.`);

let rewritten = 0;
let skipped = 0;
let failed = 0;
let jargon = 0;

for (const [index, row] of rows.entries()) {
  const before = {
    pain_points: row.pain_points || [],
    how_we_help: row.how_we_help || [],
    outreach_angle: row.outreach_angle || "",
  };

  if (!readsAsAnAudit(before)) {
    skipped += 1;
    continue;
  }

  let result;
  try {
    result = await reframeResearchCopy({ companyName: row.company_name, copy: before });
  } catch (error) {
    failed += 1;
    console.log(`  ${row.company_name}: ${error instanceof Error ? error.message : error}`);
    continue;
  }

  if (!result.ok) {
    failed += 1;
    console.log(`  ${row.company_name}: kept as it was (${result.reason})`);
    continue;
  }

  if (result.jargon) jargon += 1;

  if (!APPLY) {
    if (rewritten < 2) {
      console.log(`\n--- ${row.company_name}`);
      console.log(`before: ${String(before.pain_points[0] || before.outreach_angle).slice(0, 260)}`);
      console.log(`after : ${String(result.copy.pain_points[0] || result.copy.outreach_angle).slice(0, 260)}`);
    }
    rewritten += 1;
    continue;
  }

  await client.query(
    `update public.prospect_companies
        set research_copy_original = $2,
            pain_points = $3,
            how_we_help = $4,
            outreach_angle = $5,
            updated_at = now()
      where id = $1
        and research_copy_original is null`,
    [
      row.id,
      JSON.stringify(before),
      JSON.stringify(result.copy.pain_points),
      JSON.stringify(result.copy.how_we_help),
      result.copy.outreach_angle,
    ],
  );
  rewritten += 1;
  if ((index + 1) % 25 === 0) console.log(`  ${index + 1} of ${rows.length} done`);
}

console.log(`\n${APPLY ? "Rewritten" : "Would rewrite"}: ${rewritten}. Already reading as opportunities: ${skipped}. Kept as they were: ${failed}. Still naming technology: ${jargon}.`);
if (!APPLY) console.log("Nothing was saved. Run it again with --apply.");
await client.end();
