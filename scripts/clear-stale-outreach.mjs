/**
 * Clears drafted outreach that repeats a claim we have since withdrawn.
 *
 * The findings were corrected in place, but a first email or an outreach angle
 * written before that correction still carries the old sentence in prose. Prose
 * cannot be patched honestly by pattern, so the draft is cleared rather than
 * edited: the next person to open the company gets a fresh one written from
 * what we can actually stand behind.
 *
 * Sent mail is not touched. These are drafts; sending is recorded separately.
 *
 *   node scripts/clear-stale-outreach.mjs [--apply]
 */
import "dotenv/config";
import path from "node:path";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { createJiti } from "jiti";

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "clear-stale-outreach.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { clientSafeClaims } = await jiti.import("../src/lib/prospect-claims.ts");

const APPLY = process.argv.includes("--apply");
const STALE = /(could not be read|no profile image|lack of a profile image|absence of a profile|no dated markup|dated markup|receives mail through|live and deliverable)/i;

const pool = new pg.Pool({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const { rows } = await pool.query(
  `select id::text, company_name, outreach_angle, outreach_email, outreach_subject, how_we_help
     from public.prospect_companies
    where outreach_angle ~* $1 or outreach_email ~* $1 or how_we_help::text ~* $1`,
  [STALE.source],
);

console.log(`${rows.length} companies carry drafted outreach written from a withdrawn claim.${APPLY ? "" : " Reporting only."}`);

let cleared = 0;
for (const row of rows) {
  const dropAngle = STALE.test(String(row.outreach_angle || ""));
  const dropEmail = STALE.test(String(row.outreach_email || ""));
  const help = clientSafeClaims(row.how_we_help).filter((entry) => !STALE.test(entry));

  if (APPLY) {
    await pool.query(
      `update public.prospect_companies
          set outreach_angle = case when $2 then null else outreach_angle end,
              outreach_email = case when $3 then null else outreach_email end,
              outreach_subject = case when $3 then null else outreach_subject end,
              how_we_help = $4::jsonb,
              updated_by = 'claim review',
              updated_at = now()
        where id = $1::uuid`,
      [row.id, dropAngle, dropEmail, JSON.stringify(help)],
    );
  }
  cleared += 1;
}

console.log(`done: ${cleared} ${APPLY ? "cleared" : "would be cleared"}`);
await pool.end();
