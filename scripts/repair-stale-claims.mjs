/**
 * Two last corrections, both about claims that outlived their evidence.
 *
 * A company told its website failed, whose website we have since re-checked
 * and found working, is being shown a finding we ourselves no longer hold.
 * And "no social accounts were found" reads as a verdict on the company when
 * it is really a statement about how far our search reached, so it is reworded
 * to say that plainly.
 *
 *   node scripts/repair-stale-claims.mjs [--apply]
 */
import "dotenv/config";
import pg from "pg";

const APPLY = process.argv.includes("--apply");
const pool = new pg.Pool({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const FAILED_SITE = /did not return a usable page|neither https?:\/\/\S+ nor \S+ served a page|the website for .* is currently down/i;
const NO_SOCIALS = "No social accounts were found, so there is no brand presence to keep consistent with the website.";
const REWORDED = "No social accounts were found for this company on its website or through an open web search.";

/**
 * A long run over a hosted database will lose a connection sooner or later.
 * One dropped socket must not cost the whole pass, so every write is retried
 * and the selection is re-read each round: the script picks up wherever it
 * stopped rather than starting again.
 */
async function withRetry(run) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

const SELECT = 
  `select id::text, website_status, website_findings, pain_points, brand_consistency
     from public.prospect_companies
    where ((pain_points::text ~* 'did not return a usable page|is currently down'
            or website_findings::text ~* 'did not return a usable page')
           and coalesce(website_status, 'unknown') <> 'broken')
       or pain_points::text like '%there is no brand presence to keep consistent%'
       or brand_consistency::text like '%there is no brand presence to keep consistent%'
    limit 400`;

console.log(APPLY ? "Correcting in rounds of 400 until none are left." : "Reporting only.");

let withdrawn = 0;
let reworded = 0;

for (;;) {
  const { rows } = await withRetry(() => pool.query(SELECT));
  if (!rows.length) break;

  for (const row of rows) {
  const stillBroken = row.website_status === "broken";
  const clean = (list) => (Array.isArray(list) ? list : []).filter((entry) => {
    const text = String(entry || "");
    // Only drop the failure sentence where our own verified status disagrees
    // with it. Where the site really is down, the finding stands.
    if (!stillBroken && FAILED_SITE.test(text)) { withdrawn += 1; return false; }
    return true;
  }).map((entry) => {
    const text = String(entry || "");
    if (text.includes("there is no brand presence to keep consistent")) {
      reworded += 1;
      return text.replace(NO_SOCIALS, REWORDED).replace(
        /No social accounts were found, so there is no brand presence to keep consistent with the website\./g,
        REWORDED,
      );
    }
    return entry;
  });

  const findings = (Array.isArray(row.brand_consistency) ? row.brand_consistency : []).map((finding) => {
    if (!finding || typeof finding !== "object") return finding;
    if (!String(finding.detail || "").includes("there is no brand presence to keep consistent")) return finding;
    reworded += 1;
    return { ...finding, detail: REWORDED };
  });

  if (APPLY) {
    await withRetry(() => pool.query(
      `update public.prospect_companies
          set website_findings = $2::jsonb, pain_points = $3::jsonb, brand_consistency = $4::jsonb,
              updated_by = 'claim review', updated_at = now()
        where id = $1::uuid`,
      [row.id, JSON.stringify(clean(row.website_findings)), JSON.stringify(clean(row.pain_points)), JSON.stringify(findings)],
    ));
  }
  }

  console.log(`  ${withdrawn} withdrawn, ${reworded} reworded so far`);
  if (!APPLY) break;
}

console.log(`done: ${withdrawn} stale failure claims withdrawn, ${reworded} social-presence claims reworded`);
await pool.end();
