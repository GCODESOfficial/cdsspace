/**
 * Re-checks the website verdicts that a single failed read could produce.
 *
 *  1. "Broken website": every company marked broken is probed again, on both
 *     its bare and www address, twice each. One that answers at all is up,
 *     so the verdict is withdrawn and the company is queued for fresh
 *     research. Only a site nothing answers for stays broken.
 *  2. "PHP-built": records without a named platform are read again with the
 *     corrected check, which no longer counts other sites' .php links (a
 *     Facebook share button) as the company's own.
 *  3. "Poor branding" resting only on "no social accounts" for a site we
 *     could not read is withdrawn: an unread site proves nothing about them.
 *
 *   node scripts/recheck-flagged-websites.mjs [--apply]
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { createJiti } from "jiti";

const APPLY = process.argv.includes("--apply");
const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "recheck-flagged-websites.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { detectWebsiteStack } = await jiti.import("../src/lib/prospect-stack-check.ts");

const pool = new pg.Pool({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 6,
});
const AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const UNREAD = "The website answers, but our check could not read it this time. It was not assessed, and nothing here should be read as a fault.";

async function pool12(items, run) {
  const queue = [...items];
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;
      await run(item).catch((error) => console.log("  skipped:", error.message));
    }
  }));
}

/** Any HTTP answer at all, from either host, on either of two tries. */
async function answers(website, domain) {
  const bare = String(domain || "").replace(/^www\./, "") || (() => { try { return new URL(website).hostname.replace(/^www\./, ""); } catch { return ""; } })();
  const urls = [website, bare && `https://${bare}/`, bare && `https://www.${bare}/`].filter(Boolean);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (const url of new Set(urls)) {
      try {
        const response = await fetch(url, { redirect: "follow", headers: { "User-Agent": AGENT, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(15_000) });
        await response.body?.cancel().catch(() => undefined);
        return { status: response.status, url };
      } catch { /* no answer from this one */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

console.log(APPLY ? "Applying corrections." : "Reporting only. Pass --apply to write.");

// 1. Broken
const { rows: broken } = await pool.query(`select id::text, company_name, website, domain from public.prospect_companies where website_status = 'broken' and website is not null`);
let withdrawn = 0;
let stillBroken = 0;
await pool12(broken, async (row) => {
  const answer = await answers(row.website, row.domain);
  if (!answer) { stillBroken += 1; return; }
  withdrawn += 1;
  if (withdrawn <= 15) console.log(`UP   ${answer.status}  ${row.company_name}  ${answer.url}`);
  if (!APPLY) return;
  await pool.query(
    `update public.prospect_companies
        set website_status = 'unknown', website_score = null,
            issues = array_remove(array_remove(issues, 'broken_website'), 'poor_branding'),
            website_findings = (
              select coalesce(jsonb_agg(case when value::text ~* 'did not return a usable page' then to_jsonb($2::text) else value end), '[]'::jsonb)
                from jsonb_array_elements(coalesce(website_findings, '[]'::jsonb)) as value
            ),
            enrichment_status = 'queued', enrichment_attempts = 0, enrichment_error = null, retry_requested_at = now(),
            updated_by = 'website recheck', updated_at = now()
      where id = $1::uuid`,
    [row.id, UNREAD],
  );
});
console.log(`broken: ${broken.length} checked, ${withdrawn} answer and are withdrawn${APPLY ? " and queued for research" : ""}, ${stillBroken} still do not answer`);

// 2. PHP without a named platform
const { rows: php } = await pool.query(`select id::text, company_name, website from public.prospect_companies where website_stack = 'php' and website_stack_platform is null and website is not null`);
let cleared = 0;
await pool12(php, async (row) => {
  const detection = await detectWebsiteStack(row.website).catch(() => null);
  if (!detection || detection.stack === "unknown") return; // unreadable now: leave the earlier reading alone
  const isPhp = detection.stack === "php";
  if (!isPhp) { cleared += 1; if (cleared <= 15) console.log(`NOT PHP  ${detection.platform || detection.stack}  ${row.company_name}  ${row.website}`); }
  if (!APPLY) return;
  await pool.query(
    `update public.prospect_companies
        set website_stack = $2, website_stack_platform = $3, website_stack_confidence = $4, website_stack_evidence = $5::jsonb,
            issues = case when $6::boolean
              then (select array_agg(distinct issue) from unnest(issues || array['php_website']) as issue)
              else array_remove(issues, 'php_website') end,
            website_stack_at = now(), updated_by = 'website recheck', updated_at = now()
      where id = $1::uuid`,
    [row.id, detection.stack, detection.platform, detection.confidence, JSON.stringify(detection.evidence), isPhp],
  );
});
console.log(`php: ${php.length} re-read, ${cleared} were not PHP after all`);

// 3. Poor branding resting on an unread site's missing socials
const POOR = `
  from public.prospect_companies c
 where 'poor_branding' = any(c.issues)
   and coalesce(c.website_status, 'unknown') in ('unknown', 'broken')
   and not exists (
     select 1 from jsonb_array_elements(case when jsonb_typeof(c.brand_consistency) = 'array' then c.brand_consistency else '[]'::jsonb end) f
      where f->>'status' = 'missing' and f->>'area' ~* 'brand image|logo|profile'
   )`;
const { rows: [{ n: poorCount }] } = await pool.query(`select count(*)::int n ${POOR}`);
if (APPLY) await pool.query(`update public.prospect_companies set issues = array_remove(issues, 'poor_branding'), updated_by = 'website recheck', updated_at = now() where id in (select c.id ${POOR})`);
console.log(`poor branding on unread sites: ${poorCount}${APPLY ? " withdrawn" : " would be withdrawn"}`);

await pool.end();
