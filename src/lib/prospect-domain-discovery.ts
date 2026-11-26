import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";
import { isExcludedDomain } from "@/lib/prospect-exclusions";
import { fetchPublicPage, isSocialHost, searchOpenWeb } from "@/lib/sales-growth-research";
import {
  domainLooksLikeCompany,
  domainResolves,
  EXCLUDED_RESULT_HOSTS,
  nameTokens,
} from "@/lib/prospect-enrichment";

/**
 * Finding the website a register never recorded.
 *
 * A million rows in the directory are a company name and a country, nothing
 * more. Full research on one of those costs as much as research on a real
 * prospect and returns almost nothing, because everything worth knowing is
 * read off a website.
 *
 * This pass is the cheap step before that one: no AI, no model tokens. It
 * guesses the obvious domains a company would own and checks whether they
 * resolve, and only then falls back to one web search. A company whose site
 * is found becomes a priority-0 row and is picked up by ordinary research on
 * its next sweep; a company with no site is marked as looked at, so the
 * search is never paid for twice.
 */

/** Where a website came from, kept so a wrong guess can be traced. */
export type DomainDiscovery = {
  website: string;
  domain: string;
  method: "guess" | "search";
  evidence: string;
};

/** Country code top-level domains worth trying, by country name. */
const COUNTRY_TLDS: Record<string, string[]> = {
  nigeria: ["com.ng", "ng"], kenya: ["co.ke", "ke"], ghana: ["com.gh", "gh"], "south africa": ["co.za"],
  rwanda: ["rw"], uganda: ["co.ug"], tanzania: ["co.tz"], egypt: ["com.eg"], morocco: ["ma"],
  "united kingdom": ["co.uk", "uk"], ireland: ["ie"], germany: ["de"], france: ["fr"], spain: ["es"],
  italy: ["it"], netherlands: ["nl"], belgium: ["be"], switzerland: ["ch"], austria: ["at"],
  sweden: ["se"], norway: ["no"], denmark: ["dk"], finland: ["fi"], poland: ["pl"], portugal: ["pt"],
  estonia: ["ee"], latvia: ["lv"], lithuania: ["lt"], czechia: ["cz"], "czech republic": ["cz"],
  romania: ["ro"], bulgaria: ["bg"], greece: ["gr"], turkey: ["com.tr"], india: ["in", "co.in"],
  singapore: ["com.sg", "sg"], malaysia: ["com.my"], indonesia: ["co.id"], philippines: ["com.ph"],
  japan: ["co.jp", "jp"], china: ["cn", "com.cn"], "hong kong": ["com.hk", "hk"], australia: ["com.au"],
  "new zealand": ["co.nz"], canada: ["ca"], brazil: ["com.br"], mexico: ["com.mx"], argentina: ["com.ar"],
  chile: ["cl"], colombia: ["com.co"], "united arab emirates": ["ae"], "saudi arabia": ["com.sa"],
  israel: ["co.il"], qatar: ["qa"], kuwait: ["com.kw"],
};

// .com first: when a company owns both, the global domain is the canonical
// one. The country domain follows, because a local business usually has only
// that.
const GLOBAL_TLDS = ["com"];
const FALLBACK_TLDS = ["co", "net", "io"];
/** A guess has to be distinctive, or every short name collides with a squatter. */
const MIN_LABEL_LENGTH = 5;
const MAX_GUESSES = 8;

/** Legal forms, which are never part of the domain a company registers. */
const LEGAL_FORM = /^(inc|incorporated|ltd|limited|llc|llp|lp|plc|corp|corporation|co|company|gmbh|ag|sa|nv|bv|oy|oyj|ab|as|a\/s|aps|spa|srl|sarl|pty|pte|kk|ou|oü|sia|uab|doo|zoo|kft|dba)$/i;

/**
 * The words a domain would be built from.
 *
 * Unlike the matcher's tokens this keeps short, distinctive fragments: "3F"
 * and "3D" are exactly what makes "3F Finance" different from any other
 * finance company, and dropping them is how a guess lands on finance.co.
 */
function domainWords(companyName: string): string[] {
  return companyName
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0 && !LEGAL_FORM.test(word));
}

/**
 * The domain labels this company would plausibly own.
 *
 * Only the whole name is guessed, never one word of it: a single word is
 * almost always a common noun that somebody else already owns.
 */
function candidateLabels(companyName: string): string[] {
  const words = domainWords(companyName);
  if (!words.length) return [];
  // A one-word name has to carry itself, so it must be a distinctive word
  // rather than a generic one the matcher would have thrown away.
  if (words.length === 1) {
    const only = words[0];
    const distinctive = nameTokens(companyName).includes(only);
    return distinctive && only.length >= MIN_LABEL_LENGTH ? [only] : [];
  }
  // The leading word on its own is worth trying (Honeywell International
  // trades at honeywell.com) but only when it is distinctive: a generic lead
  // is how a guess lands on finance.co. The page check is the real guard.
  const lead = words[0];
  // Only when the first word is effectively the whole name. See
  // leadWordIdentifies: one of four words identifies nobody.
  const leadIsDistinctive = nameTokens(companyName).includes(lead) && leadWordIdentifies(companyName);
  const labels = [
    words.join(""),
    words.join("-"),
    words.slice(0, 2).join(""),
    leadIsDistinctive ? lead : "",
  ];
  return Array.from(new Set(labels.filter((label) => label.length >= MIN_LABEL_LENGTH)));
}

/**
 * Domains that belong to a kind of body, not to whoever shares its name.
 *
 * franklin.edu is Franklin University. It was accepted as the website of
 * Franklin BSP Realty Trust, a proposal was written about a university, and
 * it was emailed to their admissions office. A realty trust does not hold a
 * .edu, and no amount of name resemblance makes one.
 */
const INSTITUTION_TLD = /\.(edu|ac\.[a-z]{2}|gov|gov\.[a-z]{2}|mil|int)$/i;
const INSTITUTION_WORD = /\b(universit|college|school|academy|institute|polytechnic|faculty|campus|ministry|department of|council|agency|authority|commission|government)/i;

function institutionMismatch(domain: string, companyName: string): boolean {
  return INSTITUTION_TLD.test(domain) && !INSTITUTION_WORD.test(companyName);
}

/**
 * Whether the company's name is distinctive enough for its first word alone
 * to identify it.
 *
 * Honeywell International trades at honeywell.com, so the shortcut is real.
 * Franklin BSP Realty Trust does not trade at franklin.anything, and the
 * difference is how much of the name the first word actually is. One content
 * word carries itself; one of four does not.
 */
function leadWordIdentifies(companyName: string): boolean {
  const words = domainWords(companyName).filter((word) => !DESCRIPTIVE_WORD.test(word));
  return words.length <= 1;
}

/**
 * Words that say nothing about who a company is or what it does.
 *
 * Only these may be dropped before deciding whether the first word carries
 * the name. "Honeywell International" is Honeywell; the second word tells you
 * nothing and honeywell.com is theirs.
 *
 * What is deliberately not here is the industry. An earlier version dropped
 * those too, so "Xenon Pharmaceuticals" became "Xenon" and matched xenon.bot,
 * a service that saves Discord servers. "Pharmaceuticals" is the word that
 * tells the two apart, which makes it the last word to throw away.
 */
const DESCRIPTIVE_WORD = /^(international|global|worldwide|intl|group|holdings?|holding|partners?|ventures?|enterprises?|company|companies|corp|the|and|of)$/i;

function tldsFor(country: string | null) {
  const key = String(country || "").trim().toLowerCase();
  return Array.from(new Set([...GLOBAL_TLDS, ...(COUNTRY_TLDS[key] || []), ...FALLBACK_TLDS]));
}

/**
 * A guessed domain only counts when it resolves. Resolution alone is not
 * proof the company owns it, so the name still has to match the domain, which
 * is the same test the research pass applies to a search result.
 */
async function guessWebsite(companyName: string, country: string | null): Promise<DomainDiscovery | null> {
  const labels = candidateLabels(companyName);
  if (!labels.length) return null;
  const tlds = tldsFor(country);

  // Every spelling of the name is tried on .com before any of them is tried
  // on a lesser domain. Walking one label through every TLD first used the
  // whole budget on "honeywellinternational" and never reached honeywell.com.
  const candidates: string[] = [];
  for (const tld of tlds) {
    for (const label of labels) {
      candidates.push(`${label}.${tld}`);
      if (candidates.length >= MAX_GUESSES) break;
    }
    if (candidates.length >= MAX_GUESSES) break;
  }

  for (const domain of candidates) {
    if (isExcludedDomain(domain) || isSocialHost(domain)) continue;
    if (!domainLooksLikeCompany(domain, companyName)) continue;
    if (!(await domainResolves(`https://${domain}`))) continue;
    // Resolving is not owning. A parked page, a squatter and a different
    // company with a similar name all resolve, so the page itself has to
    // name the company before the domain is recorded as theirs.
    if (await pageNamesCompany(`https://${domain}`, companyName)) {
      return { website: `https://${domain}`, domain, method: "guess", evidence: `dns+page:${domain}` };
    }
  }
  return null;
}

/**
 * True when the page at this address actually names the company.
 *
 * Plenty of real sites refuse an automated reader with a 403 or drop the
 * connection, and treating that as "not their site" loses genuine companies.
 * When the page cannot be read at all, an exact whole-name domain is accepted
 * on its own: texasroadhouse.com for Texas Roadhouse is evidence enough. A
 * partial match is not, and stays rejected.
 */
async function pageNamesCompany(url: string, companyName: string) {
  try {
    const page = await fetchPublicPage(url);
    const haystack = `${page.title} ${page.text.slice(0, 4000)}`.toLowerCase().replace(/[^a-z0-9]+/g, " ");
    const words = domainWords(companyName);
    if (!words.length) return false;
    // Every word of the name has to be on the page, so "3F Finance" does not
    // settle for a page that merely says "finance".
    if (words.every((word) => haystack.includes(word))) return true;
    if (haystack.replace(/ /g, "").includes(words.join(""))) return true;
    // A domain that is exactly the company's distinctive leading word, on a
    // page that says that word, is their site: Honeywell International trades
    // at honeywell.com and never spells the full legal name on the homepage.
    const label = url.replace(/^https?:\/\//, "").replace(/^www\./, "").split(".")[0];
    return label === words[0]
      && leadWordIdentifies(companyName)
      && nameTokens(companyName).includes(words[0])
      && haystack.includes(words[0]);
  } catch {
    const label = url.replace(/^https?:\/\//, "").replace(/^www\./, "").split(".")[0];
    return label === domainWords(companyName).join("");
  }
}

/** One search, used only when no obvious domain answered. */
async function searchWebsite(companyName: string, country: string | null): Promise<DomainDiscovery | null> {
  const results = await searchOpenWeb(`"${companyName}" ${country || ""} official website`.trim(), 8).catch(() => []);
  const shortlist = results.filter((result) => (
    !isSocialHost(result.domain)
    && !EXCLUDED_RESULT_HOSTS.test(result.domain)
    && !isExcludedDomain(result.domain)
    && !institutionMismatch(result.domain, companyName)
    && domainLooksLikeCompany(result.domain, companyName)
  ));

  // The name resembling the domain is where this used to stop, and it is not
  // evidence of anything: a search for "Franklin BSP Realty Trust" returns
  // franklin.edu, and the label matches. The page itself has to say who it
  // belongs to, which is the same test the guessed domains already face.
  for (const hit of shortlist.slice(0, 4)) {
    if (await pageNamesCompany(`https://${hit.domain}`, companyName)) {
      return { website: `https://${hit.domain}`, domain: hit.domain, method: "search", evidence: hit.url };
    }
  }
  return null;
}

/** The website for one company, cheapest method first. */
export async function discoverWebsite(input: { companyName: string; country: string | null }): Promise<DomainDiscovery | null> {
  if (!input.companyName.trim()) return null;
  const found = (await guessWebsite(input.companyName, input.country))
    || (await searchWebsite(input.companyName, input.country));
  // Last gate, so no route can hand back a university or a ministry for a
  // company that is neither.
  if (found && institutionMismatch(found.domain, input.companyName)) return null;
  return found;
}

export type DomainDiscoveryResult = {
  checked: number;
  found: number;
  remaining: number;
  companies: Array<{ id: string; company_name: string; website: string | null; method: string | null }>;
};

/**
 * One pass over companies with no website.
 *
 * Rows are claimed by stamping `domain_search_at`, so two passes never spend
 * the same search twice and a pass that dies simply leaves the row stamped and
 * skipped. Finding a website raises the company into the research queue's
 * priority band on its own, because research_priority is generated from it.
 */
export async function runDomainDiscoveryPass(input: { limit: number; actor: string }): Promise<DomainDiscoveryResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit) || 10, 1), 50);

  const claimed = await glashQuery<{ id: string; company_name: string; country: string | null; hq_country: string | null }>(
    `update public.prospect_companies set domain_search_at = now()
      where id in (
        select id from public.prospect_companies
         where website is null and domain_search_at is null and enrichment_status = 'queued'
         order by (coalesce(lower(nullif(trim(hq_country), '')), lower(nullif(trim(country), '')), '')
                   = any (array['united states','united states of america','usa','u.s.a.','us','u.s.','america'])), created_at
         limit $1
         for update skip locked
      )
      returning id::text, company_name, country, hq_country`,
    [limit],
  );

  const companies: DomainDiscoveryResult["companies"] = [];
  let found = 0;

  for (const row of claimed) {
    let discovery: DomainDiscovery | null = null;
    try {
      discovery = await discoverWebsite({ companyName: row.company_name, country: row.hq_country || row.country });
    } catch {
      discovery = null;
    }

    if (discovery) {
      found += 1;
      await glashQuery(
        `update public.prospect_companies
            set website = $2, domain = coalesce(domain, $3), domain_search_method = $4,
                domain_search_evidence = $5, updated_by = $6, updated_at = now()
          where id = $1::uuid and website is null`,
        [row.id, discovery.website, discovery.domain, discovery.method, discovery.evidence, input.actor],
      ).catch(() => undefined);
    } else {
      await glashQuery(
        `update public.prospect_companies set domain_search_method = 'none', updated_at = now() where id = $1::uuid`,
        [row.id],
      ).catch(() => undefined);
    }

    companies.push({
      id: row.id,
      company_name: row.company_name,
      website: discovery?.website || null,
      method: discovery?.method || null,
    });
  }

  const remaining = await glashQuery<{ total: string }>(
    `select count(*)::text as total from public.prospect_companies
      where website is null and domain_search_at is null and enrichment_status = 'queued'`,
  ).catch(() => [{ total: "0" }]);

  return { checked: claimed.length, found, remaining: Number(remaining[0]?.total || 0), companies };
}
