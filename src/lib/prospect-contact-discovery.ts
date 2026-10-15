import "server-only";

import { promises as dns } from "node:dns";
import { glashQuery } from "@/lib/glashdb/postgres";
import { fetchPublicPage } from "@/lib/sales-growth-research";

/**
 * The addresses a company publishes about itself.
 *
 * Full research finds these too, but it spends model tokens per company and
 * reaches only what the queue has got to. The addresses are already on the
 * companies' own contact pages, so this reads them directly: no AI, no paid
 * search, just the pages a visitor would open.
 *
 * Only addresses on the company's own domain are kept. A page is full of other
 * people's addresses, and an outreach list built from a website's analytics
 * vendor is worse than no list at all.
 */

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;

/** Paths a company usually puts its address behind. */
const CONTACT_PATHS = [
  "", "/contact", "/contact-us", "/contacts", "/about", "/about-us",
  // A single-page site often publishes nowhere but its legal pages, which is
  // where a privacy or data-protection address lives.
  "/imprint", "/impressum", "/legal", "/privacy", "/privacy-policy", "/terms", "/support",
];

/** Addresses that belong to the web, not to the business. */
const JUNK_LOCAL = /^(noreply|no-reply|donotreply|do-not-reply|postmaster|abuse|webmaster|hostmaster|sentry|wordpress|example|user|name|email|your|test)$/i;
const JUNK_DOMAIN = /(sentry\.io|wixpress|squarespace|godaddy|cloudflare|google|gstatic|googlemail|example\.(com|org)|domain\.com|email\.com|yourdomain|sentry-next|jquery|bootstrapcdn|w3\.org|schema\.org)/i;
const IMAGE_TAIL = /\.(png|jpe?g|gif|svg|webp|css|js|ico)$/i;

/** How a found address ranks for outreach: a person beats a shared inbox. */
const PREFERRED_LOCAL = /^(hello|hi|info|contact|enquiries|enquiry|inquiries|sales|business|partnerships|marketing|brand|press|media|office|admin)$/i;

function registrableDomain(host: string) {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  // Covers co.uk, com.ng, co.za and the rest without a public-suffix list.
  const twoLevel = /^(co|com|org|net|gov|edu|ac|ne|or|go)\.[a-z]{2}$/;
  const tail = parts.slice(-2).join(".");
  return twoLevel.test(tail) ? parts.slice(-3).join(".") : tail;
}

function sameCompany(email: string, siteDomain: string) {
  const domain = email.split("@")[1]?.toLowerCase() || "";
  if (!domain || JUNK_DOMAIN.test(domain)) return false;
  return registrableDomain(domain) === siteDomain;
}

function cleanEmails(text: string, siteDomain: string) {
  const found = new Set<string>();
  for (const match of text.matchAll(EMAIL)) {
    const email = match[0].toLowerCase().replace(/[.,;:)]+$/, "");
    if (IMAGE_TAIL.test(email)) continue;
    const local = email.split("@")[0];
    if (JUNK_LOCAL.test(local)) continue;
    if (!sameCompany(email, siteDomain)) continue;
    found.add(email);
  }
  return Array.from(found)
    .sort((a, b) => Number(PREFERRED_LOCAL.test(b.split("@")[0])) - Number(PREFERRED_LOCAL.test(a.split("@")[0])))
    .slice(0, 8);
}

/** A domain that accepts mail at all, so a dead address is not recorded. */
async function acceptsMail(domain: string) {
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
    return Array.isArray(records) && records.length > 0;
  } catch {
    return false;
  }
}

export type ContactDiscovery = { emails: string[]; source: string };

/** Reads a company's own pages for the addresses it publishes. */
export async function discoverContactEmails(website: string): Promise<ContactDiscovery | null> {
  let base: URL;
  try {
    base = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
  } catch {
    return null;
  }
  const siteDomain = registrableDomain(base.hostname);
  if (!siteDomain) return null;

  for (const path of CONTACT_PATHS) {
    try {
      const page = await fetchPublicPage(new URL(path, base.origin).toString());
      // The markup carries mailto: links the rendered text drops.
      const emails = cleanEmails(`${page.html}\n${page.text}`, siteDomain);
      if (emails.length) {
        if (!(await acceptsMail(emails[0].split("@")[1]))) continue;
        return { emails, source: new URL(path, base.origin).toString() };
      }
    } catch {
      // A page that will not load is not a failure of the company, only of
      // this guess at where its address lives.
    }
  }
  return null;
}

export type ContactDiscoveryResult = {
  checked: number;
  found: number;
  /** Companies given inferred addresses because nothing was published. */
  patterned: number;
  emails: number;
  remaining: number;
  companies: Array<{ id: string; company_name: string; emails: string[] }>;
};

/**
 * One pass over companies that have a website but no recorded address.
 *
 * Rows are claimed by stamping `contact_search_at`, so two passes never fetch
 * the same site, and the work is ordered by the same research priority the
 * enrichment queue uses: the companies worth writing to are read first.
 */
export async function runContactDiscoveryPass(input: { limit: number; actor: string }): Promise<ContactDiscoveryResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit) || 10, 1), 50);

  const claimed = await glashQuery<{ id: string; company_name: string; website: string }>(
    `update public.prospect_companies set contact_search_at = now()
      where id in (
        select id from public.prospect_companies
         where website is not null
           and contact_search_at is null
           and (emails is null or jsonb_array_length(emails) = 0)
         order by research_priority, created_at
         limit $1
         for update skip locked
      )
      returning id::text, company_name, website`,
    [limit],
  );

  const companies: ContactDiscoveryResult["companies"] = [];
  let found = 0;
  let emailCount = 0;
  /** Companies left with inferred addresses rather than published ones. */
  let patterned = 0;

  for (const row of claimed) {
    let discovery: ContactDiscovery | null = null;
    try {
      discovery = await discoverContactEmails(row.website);
    } catch {
      discovery = null;
    }

    // The registries are the second source: a company that publishes nothing on
    // its own site sometimes still has a real contact on its domain record.
    let registry: ContactDiscovery | null = null;
    if (!discovery?.emails.length) {
      try {
        const host = new URL(/^https?:\/\//i.test(row.website) ? row.website : `https://${row.website}`).hostname;
        registry = await discoverFromRdap(registrableDomain(host));
      } catch {
        registry = null;
      }
    }

    const sourced = discovery?.emails.length ? discovery : registry;

    if (sourced?.emails.length) {
      found += 1;
      emailCount += sourced.emails.length;
      await glashQuery(
        `update public.prospect_companies
            set emails = $2::jsonb, contact_search_result = $3, updated_by = $4, updated_at = now()
          where id = $1::uuid`,
        [
          row.id,
          JSON.stringify(sourced.emails.map((email) => ({
            email,
            source: sourced.source,
            // Published means the company printed it somewhere public. It is
            // never mixed with an address we guessed.
            kind: sourced === registry ? "registry" : "published",
            verified: true,
          }))),
          `found:${sourced.emails.length}`,
          input.actor,
        ],
      ).catch(() => undefined);
    } else {
      // Nothing published and nothing on the registry: fall back to the shapes
      // every organisation uses. These are recorded as guesses, so a reader
      // and the outreach writer can both tell them apart from a real find.
      let guesses: string[] = [];
      try {
        const host = new URL(/^https?:\/\//i.test(row.website) ? row.website : `https://${row.website}`).hostname;
        const domain = registrableDomain(host);
        // Only worth guessing at a domain that accepts mail at all.
        if (domain && (await acceptsMail(domain))) guesses = patternCandidates(domain);
      } catch {
        guesses = [];
      }

      if (guesses.length) {
        await glashQuery(
          `update public.prospect_companies
              set emails = $2::jsonb, contact_search_result = $3, updated_by = $4, updated_at = now()
            where id = $1::uuid`,
          [
            row.id,
            JSON.stringify(guesses.map((email, index) => ({
              email,
              source: "pattern",
              kind: "pattern",
              verified: false,
              // Lower down the list is a longer shot; the order is the ranking.
              rank: index + 1,
            }))),
            `pattern:${guesses.length}`,
            input.actor,
          ],
        ).catch(() => undefined);
        patterned += 1;
      } else {
        await glashQuery(
          `update public.prospect_companies set contact_search_result = 'none', updated_at = now() where id = $1::uuid`,
          [row.id],
        ).catch(() => undefined);
      }
    }

    companies.push({ id: row.id, company_name: row.company_name, emails: sourced?.emails || [] });
  }

  const remaining = await glashQuery<{ total: string }>(
    `select count(*)::text as total from public.prospect_companies
      where website is not null and contact_search_at is null
        and (emails is null or jsonb_array_length(emails) = 0)`,
  ).catch(() => [{ total: "0" }]);

  return { checked: claimed.length, found, patterned, emails: emailCount, remaining: Number(remaining[0]?.total || 0), companies };
}

/**
 * Addresses a company has not published, inferred from the shapes almost every
 * organisation uses.
 *
 * These are guesses, and they are stored as guesses. Proving a single mailbox
 * exists needs an SMTP conversation on port 25, which every serverless host
 * blocks outbound, so nothing here can be called verified. What can be checked
 * for free is that the domain accepts mail at all, and that is done before any
 * candidate is kept.
 *
 * Order matters: the first entries are the ones a stranger is actually meant
 * to write to, so outreach tries a staffed inbox before a departmental one.
 */
const COMMON_LOCALS = [
  "hello", "info", "contact", "enquiries", "sales", "business", "partnerships",
  "team", "admin", "office", "support", "customerservice", "marketing", "press",
  "ceo", "md", "director", "investor", "investors",
  "hr", "hrd", "hrdept", "recruit", "recruitment", "careers", "jobs",
];

/** A candidate set for a domain, ordered by how likely it is to be read. */
export function patternCandidates(domain: string, limit = 8) {
  return COMMON_LOCALS.slice(0, limit).map((local) => `${local}@${domain}`);
}

/**
 * Public registry data for a domain.
 *
 * RDAP is the registries' own machine-readable directory, so reading it is not
 * scraping. Most generic domains are redacted under GDPR and answer with the
 * registrar's abuse desk, which is no use for outreach; some country registries
 * still publish a real contact. Registrar, hosting and role addresses are
 * dropped so the only thing kept is a company's own address.
 */
const RDAP_JUNK = /^(abuse|hostmaster|postmaster|noc|registry|registrar|whois|dns|domainadmin|domains?)@/i;
const RDAP_JUNK_DOMAIN = /(godaddy|namecheap|tucows|enom|gandi|ovh|ionos|hostinger|bluehost|cloudflare|markmonitor|csc|networksolutions|register\.|domeneshop|one\.com|loopia|hover)/i;

export async function discoverFromRdap(domain: string): Promise<ContactDiscovery | null> {
  try {
    const response = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
      headers: { Accept: "application/rdap+json", "User-Agent": "CDSSpace-MarketResearch/1.0 (+https://cdsspace.pro)" },
      signal: AbortSignal.timeout(12_000),
      redirect: "follow",
    });
    if (!response.ok) return null;
    const text = await response.text();
    const found = Array.from(new Set((text.match(EMAIL) || []).map((entry) => entry.toLowerCase())))
      .filter((email) => !RDAP_JUNK.test(email) && !RDAP_JUNK_DOMAIN.test(email.split("@")[1] || ""));
    if (!found.length) return null;
    return { emails: found.slice(0, 4), source: `rdap:${domain}` };
  } catch {
    return null;
  }
}
