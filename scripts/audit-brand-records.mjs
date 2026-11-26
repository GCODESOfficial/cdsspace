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
  // Only a website that contradicts the name is grounds for removing the
  // website. A social account belonging to somebody else is worth reporting
  // and is somebody else's account to fix, not a reason to throw away a
  // website that may be perfectly right: this pass would have wiped GSK's and
  // KKR's correct sites over their own LinkedIn and YouTube accounts.
  const siteWrong = result.mismatches.some((m) => m.field === "website");
  bad.push({ row, result, siteWrong });
  say(`MISMATCH ${row.company_name}${row.has_proposal ? " (has a proposal)" : ""}`);
  say(`   website: ${row.website}`);
  for (const m of result.mismatches) say(`   [${m.field}] ${m.detail.slice(0, 150)}`);
}
say(`records about more than one company: ${bad.length} of ${rows.rows.length}`);

const repair = bad.filter((entry) => entry.siteWrong);
say(`of those, ${repair.length} are wrong about the website itself`);

if (apply && repair.length) {
  let kept = 0;
  for (const { row } of repair) {
    /**
     * One record at a time, because one failure must not strand the rest.
     *
     * The first run of this stopped at the forty-seventh record on a unique
     * violation and left the other seventy-eight unrepaired, reporting
     * success for none of them.
     *
     * The violation itself is the index on name_key where domain is null:
     * the table allows one record per company with no domain and any number
     * with one, so clearing a domain collides whenever a domain-less twin of
     * the same company already exists. Blue Owl Capital Corp on bluefcu.com,
     * a credit union, has exactly that twin.
     *
     * When that happens the domain is left in place and everything else is
     * still done, because what stops a wrong record reaching a prospect is
     * the enrichment status, not the domain column. Research overwrites the
     * domain when it next runs.
     */
    try {
      await client.query("begin");
      await client.query(
        `update public.prospect_companies
            set website = null, domain = null, enrichment_status = 'queued', enriched_at = null,
                domain_search_at = null, domain_search_method = null, domain_search_evidence = null,
                review_status = 'new', retry_requested_at = now(), updated_at = now()
          where id = $1::uuid`, [row.id]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => []);
      if (error?.code !== "23505") { say(`FAILED ${row.company_name}: ${error?.message || error}`); continue; }
      await client.query(
        `update public.prospect_companies
            set website = null, enrichment_status = 'queued', enriched_at = null,
                domain_search_at = null, domain_search_method = null, domain_search_evidence = null,
                review_status = 'new', retry_requested_at = now(), updated_at = now()
          where id = $1::uuid`, [row.id]).catch((e) => say(`FAILED ${row.company_name}: ${e.message}`));
      kept += 1;
      say(`KEPT DOMAIN ${row.company_name}: a record with this name and no domain already exists`);
    }
    if (row.prospect_id) {
      await client.query(
        `update public.deal_prospects set website = null, email = null, updated_at = now() where id = $1::uuid`,
        [row.prospect_id]).catch(() => []);
    }
  }
  say(`sent ${repair.length} back for research with the wrong website removed`);
  if (kept) say(`${kept} of those kept their domain column because of a domain-less twin`);
} else if (!apply) {
  say("nothing written. re-run with --apply");
}
await client.end();
