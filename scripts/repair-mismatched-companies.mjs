/**
 * Undoes the damage from companies matched to the wrong website.
 *
 * A company matched on name resemblance alone was researched from somebody
 * else's site, so the proposal written about it describes the wrong business
 * and the address found on that site belongs to the wrong organisation. Nine
 * went out before anything noticed; six reached another company entirely.
 *
 * Re-addressing those proposals would not help. They argue about a university
 * to a realty trust. So the companies go back to the start with the wrong
 * website cleared, and the fixed discovery and research find the right one or
 * find nothing, which is the honest outcome.
 *
 * Usage: node scripts/repair-mismatched-companies.mjs [--apply]
 * Without --apply it reports and writes nothing.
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
  connectionString: env.GLASHDB_DIRECT_URL || env.DIRECT_URL || env.GLASHDB_DATABASE_URL || env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
const say = (line) => console.error("REPAIR " + line);
say(apply ? "applying" : "dry run, nothing will be written");

const host = (value) => {
  if (!value) return "";
  const raw = String(value).includes("@") ? String(value).split("@")[1] : String(value);
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch { return String(raw).replace(/^www\./, "").toLowerCase(); }
};
const INFRA = /^(hostmaster|postmaster|dns-admin|dnsadmin|dns|namehost|noc|abuse|domainabuse|whois|registrar|tech|soa|nameserver|root|privacy)@|@(worldnic|networksolutions|markmonitor|cscglobal|domainsbyproxy|whoisguard|privacyprotect|withheldforprivacy|contactprivacy|tucows|enom|namecheap|godaddy|secureserver|gandi|ovh|key-systems|realtimeregister|joker|dynadot|porkbun|hover|ionos)\./i;
const FILE_LIKE = /\.(png|jpe?g|gif|svg|webp|pdf|docx?|xlsx?)$/i;
const INSTITUTION = /\.(edu|gov|mil|int|ac\.[a-z]{2})$/i;
const INSTITUTION_WORD = /\b(universit|college|school|academy|institute|polytechnic|ministry|government)/i;

// 1. Contact addresses that should never have been stored.
const contacts = await client.query(
  `select id::text, email from public.prospect_company_contacts where email is not null and email <> ''`);
const badContacts = contacts.rows.filter((row) =>
  INFRA.test(row.email) || FILE_LIKE.test(row.email) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.email));
say(`contacts holding an unusable address: ${badContacts.length} of ${contacts.rows.length}`);
if (apply && badContacts.length) {
  // email_confidence is not nullable and defaults to 'unknown'. Clearing the
  // address without a confidence to match would fail the whole repair.
  await client.query(`update public.prospect_company_contacts set email = null, email_confidence = 'unknown'
     where id = any($1::uuid[])`, [badContacts.map((row) => row.id)]);
}

// 2. Companies whose website is not plausibly theirs.
const companies = await client.query(
  `select c.id::text, c.company_name, c.website, c.domain, c.prospect_id::text
     from public.prospect_companies c
    where c.prospect_id is not null and c.website is not null and c.website <> ''`);
const wrongSite = companies.rows.filter((row) =>
  INSTITUTION.test(host(row.website)) && !INSTITUTION_WORD.test(row.company_name || ""));
say(`companies pointed at an institution they are not: ${wrongSite.length}`);
for (const row of wrongSite) say(`   ${row.company_name} -> ${host(row.website)}`);

// 3. Proposals addressed outside the company's own website.
const proposals = await client.query(
  `select d.id::text, d.brand_name, d.recipient_email, d.target_url, d.status, d.prospect_id::text,
          coalesce(d.send_count,0) as send_count
     from public.deal_proposals d where d.recipient_email is not null and d.recipient_email <> ''`);
const mismatched = proposals.rows.filter((row) => {
  const mail = host(row.recipient_email);
  const site = host(row.target_url);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.recipient_email)) return true;
  if (INFRA.test(row.recipient_email) || FILE_LIKE.test(row.recipient_email)) return true;
  if (!site) return false;
  return !(mail === site || mail.endsWith(`.${site}`) || site.endsWith(`.${mail}`));
});
say(`proposals addressed to the wrong place: ${mismatched.length} of ${proposals.rows.length}`);
for (const row of mismatched) {
  say(`   ${row.brand_name} -> ${row.recipient_email} (site ${host(row.target_url) || "none"}, sent ${row.send_count}x)`);
}

if (apply) {
  // Clear the address so nothing sends to it, and park the proposal so it is
  // not counted as live work. The content is about the wrong company, so it
  // is not salvageable by changing the recipient.
  if (mismatched.length) {
    await client.query(
      `update public.deal_proposals
          set recipient_email = null, status = 'draft', stage = 'draft',
              lost_reason = coalesce(lost_reason, 'Written from the wrong company''s website. Needs re-researching.'),
              updated_at = now()
        where id = any($1::uuid[])`,
      [mismatched.map((row) => row.id)]);
  }
  // Send the companies back through discovery with the wrong site removed.
  const resetIds = Array.from(new Set([...wrongSite.map((r) => r.id),
    ...mismatched.map((r) => r.prospect_id).filter(Boolean)
      .map((pid) => companies.rows.find((c) => c.prospect_id === pid)?.id).filter(Boolean)]));
  if (resetIds.length) {
    await client.query(
      `update public.prospect_companies
          set website = null, domain = null, enrichment_status = 'queued', enriched_at = null,
              domain_search_at = null, domain_search_method = null, domain_search_evidence = null,
              emails = '[]'::jsonb, retry_requested_at = now(), updated_at = now()
        where id = any($1::uuid[])`, [resetIds]);
    await client.query(`delete from public.prospect_company_contacts where company_id = any($1::uuid[])`, [resetIds]);
  }
  // And clear the checklist entries' addresses so the address agent re-finds them.
  const prospectIds = mismatched.map((r) => r.prospect_id).filter(Boolean);
  if (prospectIds.length) {
    await client.query(`update public.deal_prospects set email = null, website = null, updated_at = now()
      where id = any($1::uuid[])`, [prospectIds]);
  }
  say(`reset ${resetIds.length} companies and ${prospectIds.length} checklist entries for re-research`);
}

say(apply ? "done" : "nothing written. re-run with --apply");
await client.end();
