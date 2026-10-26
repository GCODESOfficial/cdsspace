/**
 * Withdraws every claim we cannot stand behind, across the whole directory.
 *
 * Research used to record its own failures as findings about the company:
 * "no profile image could be read", "no logo that could be read", "no dated
 * markup signals were detected". A prospect reading any of those can disprove
 * it by opening their own page, and the one that matters to us is the one we
 * lose. It also recorded internal contact intelligence, such as which mail
 * provider a domain uses, as a problem the company has.
 *
 * This applies the same gate the live code now applies at write time, to the
 * analysis already stored, and recomputes the issue tags that those claims
 * raised.
 *
 *   node scripts/repair-prospect-claims.mjs [--apply] [limit]
 */
import "dotenv/config";
import path from "node:path";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { createJiti } from "jiti";

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "repair-prospect-claims.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { clientSafeClaims, isClientSafeClaim } = await jiti.import("../src/lib/prospect-claims.ts");

const APPLY = process.argv.includes("--apply");
const LIMIT = Number(process.argv.find((value) => /^\d+$/.test(value))) || 2000000;
const BATCH = 500;

const pool = new pg.Pool({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

/**
 * A stored brand finding, re-judged.
 *
 * A "missing" whose wording admits we could not look becomes "unchecked": the
 * record keeps what happened, and nothing claims anything about the company.
 */
function regrade(finding) {
  if (!finding || typeof finding !== "object") return finding;
  if (finding.status !== "missing") return finding;
  if (isClientSafeClaim(finding.detail)) return finding;
  return { ...finding, status: "unchecked" };
}

let seen = 0;
let changed = 0;
let claimsWithdrawn = 0;
let findingsRegraded = 0;
let issuesCleared = 0;
// Keyset pagination over the rows that actually carry an analysis. Most of the
// directory is still queued and has nothing to review, and paging through all
// of it by offset would cost more with every batch.
let after = "00000000-0000-0000-0000-000000000000";

for (;;) {
  const { rows } = await pool.query(
    `select id::text, website_findings, pain_points, brand_consistency, issues, socials
       from public.prospect_companies
      where id > $2::uuid
        and (coalesce(jsonb_array_length(website_findings), 0) > 0
             or coalesce(jsonb_array_length(pain_points), 0) > 0
             or coalesce(jsonb_array_length(brand_consistency), 0) > 0)
      order by id
      limit $1`,
    [Math.min(BATCH, LIMIT - seen), after],
  );
  if (!rows.length) break;
  after = rows[rows.length - 1].id;

  for (const row of rows) {
    seen += 1;
    const websiteFindings = Array.isArray(row.website_findings) ? row.website_findings : [];
    const painPoints = Array.isArray(row.pain_points) ? row.pain_points : [];
    const findings = Array.isArray(row.brand_consistency) ? row.brand_consistency : [];
    const issues = Array.isArray(row.issues) ? row.issues : [];
    const socials = Array.isArray(row.socials) ? row.socials : [];

    const nextPainPoints = clientSafeClaims(painPoints);
    // Website findings are the evidence behind the pitch, so they are held to
    // the same standard: a note about what we could not see is not evidence.
    const nextWebsiteFindings = clientSafeClaims(websiteFindings);
    const nextFindings = findings.map(regrade);

    const regraded = nextFindings.filter((finding, index) => finding.status !== findings[index].status).length;

    // The issue tags are recomputed from what survived, by the rules research
    // itself uses, rather than cleared wholesale.
    const missingProfile = nextFindings.some((finding) => finding.status === "missing" && /profile/i.test(String(finding.area || "")));
    const missingBrandAsset = nextFindings.some((finding) => (
      finding.status === "missing" && /brand image|logo|profile|social presence/i.test(String(finding.area || ""))
    ));
    const differs = nextFindings.some((finding) => finding.status === "differs");

    const nextIssues = issues.filter((issue) => {
      if (issue === "poor_social_design") return missingProfile && socials.length > 0;
      if (issue === "poor_branding") return missingBrandAsset || socials.length === 0;
      if (issue === "inconsistent_communications") return differs;
      return true;
    });

    const touched = nextPainPoints.length !== painPoints.length
      || nextWebsiteFindings.length !== websiteFindings.length
      || regraded > 0
      || nextIssues.length !== issues.length;
    if (!touched) continue;

    changed += 1;
    claimsWithdrawn += (painPoints.length - nextPainPoints.length) + (websiteFindings.length - nextWebsiteFindings.length);
    findingsRegraded += regraded;
    issuesCleared += issues.length - nextIssues.length;

    if (APPLY) {
      await pool.query(
        `update public.prospect_companies
            set website_findings = $2::jsonb, pain_points = $3::jsonb,
                brand_consistency = $4::jsonb, issues = $5::text[],
                updated_by = 'claim review', updated_at = now()
          where id = $1::uuid`,
        [row.id, JSON.stringify(nextWebsiteFindings), JSON.stringify(nextPainPoints), JSON.stringify(nextFindings), nextIssues],
      );
    }
  }

  console.log(`${seen} read, ${changed} ${APPLY ? "corrected" : "would be corrected"}`);
  if (seen >= LIMIT) break;
}

console.log(`done: ${seen} analyses read, ${changed} corrected, ${claimsWithdrawn} claims withdrawn, ${findingsRegraded} findings regraded to unchecked, ${issuesCleared} issue tags cleared`);
await pool.end();
