/**
 * Finds company records that are about more than one company.
 *
 * The brand validation agent does this continuously once it is switched on.
 * This is the same check run over everything already on the checklist, for
 * the records that were created before it existed.
 *
 * Usage: node scripts/audit-brand-records.mjs [--apply] [--limit N]
 * Without --apply it reports and writes nothing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createJiti } from "jiti";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apply = process.argv.includes("--apply");
const limitArg = process.argv.indexOf("--limit");
const limit = limitArg > -1 ? Number(process.argv[limitArg + 1]) || 40 : 40;

const env = Object.fromEntries(readFileSync(path.join(root, ".env"), "utf8").split("\n")
  .filter((l) => /^[A-Z]/.test(l) && l.includes("="))
  .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
for (const [k, v] of Object.entries(env)) process.env[k] ||= v;

const jiti = createJiti(import.meta.url, {
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
});
const { checkBrandRecord } = await jiti.import("@/lib/brand-validation");

const client = new pg.Client({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
const say = (line) => console.error("AUDIT " + line);
say(apply ? "applying" : "dry run, nothing will be written");

const rows = await client.query(
  `select c.id::text, c.company_name, c.website, c.industry, c.brief, c.socials, c.prospect_id::text,
          exists (select 1 from public.deal_proposals d where d.prospect_id = c.prospect_id) as has_proposal
     from public.prospect_companies c
     join public.deal_prospects p on p.id = c.prospect_id
    where c.website is not null and c.website <> ''
    order by c.updated_at desc
    limit $1`, [limit]);
say(`checking ${rows.rows.length} checklist companies that have a website`);

const bad = [];
for (const row of rows.rows) {
  const socials = Array.isArray(row.socials)
    ? row.socials.map((e) => ({ url: String(e?.url || ""), platform: e?.platform || null })).filter((e) => e.url)
    : [];
  const result = await checkBrandRecord({
    companyName: row.company_name, website: row.website,
    industry: row.industry, brief: row.brief, socials,
  }).catch(() => null);
  if (!result || !result.siteRead || !result.mismatches.length) continue;
  bad.push({ row, result });
  say(`MISMATCH ${row.company_name}${row.has_proposal ? " (has a proposal)" : ""}`);
  say(`   website: ${row.website}`);
  for (const m of result.mismatches) say(`   [${m.field}] ${m.detail.slice(0, 150)}`);
}
say(`records about more than one company: ${bad.length} of ${rows.rows.length}`);

if (apply && bad.length) {
  for (const { row } of bad) {
    await client.query(
      `update public.prospect_companies
          set website = null, domain = null, enrichment_status = 'queued', enriched_at = null,
              domain_search_at = null, domain_search_method = null, domain_search_evidence = null,
              review_status = 'new', retry_requested_at = now(), updated_at = now()
        where id = $1::uuid`, [row.id]);
    if (row.prospect_id) {
      await client.query(
        `update public.deal_prospects set website = null, email = null, updated_at = now() where id = $1::uuid`,
        [row.prospect_id]).catch(() => []);
    }
  }
  say(`sent ${bad.length} back for research with the wrong website removed`);
} else if (!apply) {
  say("nothing written. re-run with --apply");
}
await client.end();
