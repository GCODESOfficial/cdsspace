import "server-only";

import { buildCandidate, type CompanyCandidate } from "@/lib/prospect-generation";
import { fetchPublicPage } from "@/lib/sales-growth-research";
import { normalizeCountry } from "@/lib/prospect-directory";

/**
 * Works a company back out of an email address.
 *
 * A list of recruitment and enquiry addresses is one of the richest prospect
 * sources there is: the part after the @ is the company's real domain, chosen
 * by the company itself, which is better evidence than a name typed into a
 * directory. This turns each address into a company the research pass can then
 * enrich as it would any other.
 *
 * Three things make it more than a string split:
 *
 *   1. Several addresses usually belong to one company (hr@ and careers@ at the
 *      same domain, or two spellings of the same host), so they are grouped and
 *      produce one company carrying every address found for it.
 *   2. A free mailbox carries no company at all. gmail, hotmail and the rest are
 *      reported back by name rather than silently dropped or, worse, turned into
 *      a company called "Gmail".
 *   3. The domain stub is a poor company name. "adcb.com" is not a brand, so the
 *      site is read for the name it gives itself, and only the stub is used when
 *      the site cannot be reached.
 */

export type EmailReverseOutcome =
  | { email: string; status: "resolved"; domain: string; company: string; source: "website" | "domain" }
  | { email: string; status: "merged"; domain: string; company: string }
  | { email: string; status: "free_mailbox"; domain: string }
  | { email: string; status: "unusable"; reason: string };

export interface EmailReverseResult {
  candidates: CompanyCandidate[];
  outcomes: EmailReverseOutcome[];
  /** Domains looked up on the web, for the rate note shown to the operator. */
  resolvedFromWebsite: number;
}

/**
 * Mailbox providers. An address here identifies a person, not a company, so no
 * company can be built from it.
 */
const FREE_MAILBOXES = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "msn.com",
  "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com", "aol.com", "icloud.com", "me.com", "mac.com",
  "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com", "yandex.ru",
  "qq.com", "163.com", "126.com", "naver.com", "rediffmail.com", "mail.ru", "inbox.com", "fastmail.com",
  "hushmail.com", "tutanota.com", "web.de", "comcast.net", "sbcglobal.net", "verizon.net", "btinternet.com",
]);

const EMAIL_SHAPE = /^[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;

/** Words a site puts in its own title that are not part of the company name. */
const TITLE_NOISE = /\b(home|homepage|welcome(?: to)?|official (?:website|site)|official|website|site|careers?|jobs?|recruitment|vacancies|contact(?: us)?|about(?: us)?)\b/gi;

/**
 * Pulls the company name out of a page's own markup.
 *
 * A site names itself in og:site_name far more reliably than in its title, so
 * that is tried first. A title is then cut at its first separator, because
 * "ADCB | Personal Banking in the UAE" names the company in the first segment
 * and describes the page in the rest.
 */
function nameFromPage(html: string, title: string): string | null {
  const ogSiteName = /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name["']/i.exec(html);
  const applicationName = /<meta[^>]+name=["']application-name["'][^>]+content=["']([^"']+)["']/i.exec(html);

  const candidates = [ogSiteName?.[1], applicationName?.[1], title];
  for (const raw of candidates) {
    if (!raw) continue;
    const firstSegment = String(raw).split(/\s[|–‐-]\s|\s::\s|\s·\s/)[0];
    const cleaned = firstSegment
      .replace(TITLE_NOISE, " ")
      .replace(/[\s,–-]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    // A page whose template interpolated a missing value serves the word
    // "undefined" as if it were a name. It is never one.
    if (/\b(undefined|null|nan)\b/i.test(cleaned)) continue;
    // A site that titles itself with its own address has told us nothing the
    // domain did not already say, and the stub capitalises it more neatly.
    if (/^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(cleaned)) continue;
    // Two characters is a real abbreviation; a single one is a stray separator.
    if (cleaned.length >= 2 && cleaned.length <= 90 && /[a-z]/i.test(cleaned)) return cleaned;
  }
  return null;
}

/**
 * Prefixes that name a region or a department rather than the company, so
 * sa.yokogawa.com is Yokogawa and careers.example.com is Example.
 */
const SUBDOMAIN_PREFIXES = new Set([
  "www", "mail", "email", "webmail", "smtp", "hr", "careers", "career", "jobs", "job", "recruit",
  "recruitment", "info", "contact", "corp", "corporate", "group", "web", "portal", "my", "app",
  "sa", "ae", "uae", "ksa", "qa", "kw", "bh", "om", "eg", "uk", "us", "eu", "me", "apac", "emea", "global",
]);

function stubFromDomain(domain: string) {
  const labels = domain.toLowerCase().split(".");
  // Drop leading labels that describe where or which department, keeping at
  // least the registrable name itself.
  let index = 0;
  while (index < labels.length - 2 && SUBDOMAIN_PREFIXES.has(labels[index])) index += 1;
  return labels[index]
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .trim();
}

/**
 * Splits a pasted block into email addresses.
 *
 * Pasted lists arrive numbered, bulleted, comma separated or one per line, and
 * the same address often appears twice, so the order of first appearance is
 * kept and later repeats are dropped.
 */
export function readEmails(input: string): { emails: string[]; rejected: string[] } {
  const emails: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();

  const tokens = String(input || "")
    .replace(/^\s*\d+\s*[-.)]\s*/gm, " ")
    .split(/[\s,;<>()[\]"']+/)
    .map((token) => token.replace(/^[-–:]+|[-–:.,;]+$/g, "").trim())
    .filter(Boolean);

  for (const token of tokens) {
    if (!token.includes("@")) continue;
    const match = EMAIL_SHAPE.exec(token);
    if (!match) {
      if (!rejected.includes(token)) rejected.push(token.slice(0, 120));
      continue;
    }
    const email = token.toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }

  return { emails, rejected };
}

/**
 * Reads each domain's own site for the name it uses, with a small amount of
 * concurrency so a long list does not take one timeout at a time.
 */
async function resolveNames(domains: string[], concurrency = 6) {
  const names = new Map<string, { company: string; source: "website" | "domain" }>();
  let index = 0;

  async function worker() {
    for (;;) {
      const current = index++;
      if (current >= domains.length) return;
      const domain = domains[current];
      let resolved: { company: string; source: "website" | "domain" } = { company: stubFromDomain(domain), source: "domain" };
      try {
        const page = await fetchPublicPage(`https://${domain}`);
        const named = nameFromPage(page.html, page.title);
        if (named) resolved = { company: named, source: "website" };
      } catch {
        // A site that is down, blocked or slow still leaves us the domain, and
        // the research pass will try it again properly later.
      }
      names.set(domain, resolved);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, domains.length) }, worker));
  return names;
}

export async function reverseEngineerFromEmails(input: {
  raw: string;
  country?: string | null;
  sourceUrl?: string | null;
  /** Reading each site is the slow part, so a caller may skip it. */
  lookupWebsites?: boolean;
}): Promise<EmailReverseResult> {
  const { emails, rejected } = readEmails(input.raw);
  const outcomes: EmailReverseOutcome[] = rejected.map((value) => ({
    email: value,
    status: "unusable" as const,
    reason: "This is not a readable email address.",
  }));

  // Group by domain, keeping the first address as the one to store against the
  // company and the rest as supporting evidence that the mailbox set is real.
  const byDomain = new Map<string, string[]>();
  for (const email of emails) {
    const domain = EMAIL_SHAPE.exec(email)![1].toLowerCase().replace(/^www\./, "");
    if (FREE_MAILBOXES.has(domain)) {
      outcomes.push({ email, status: "free_mailbox", domain });
      continue;
    }
    const existing = byDomain.get(domain);
    if (existing) existing.push(email);
    else byDomain.set(domain, [email]);
  }

  const domains = Array.from(byDomain.keys());
  const names = input.lookupWebsites === false
    ? new Map(domains.map((domain) => [domain, { company: stubFromDomain(domain), source: "domain" as const }]))
    : await resolveNames(domains);

  const country = normalizeCountry(input.country || null);
  const candidates: CompanyCandidate[] = [];
  let resolvedFromWebsite = 0;

  for (const [domain, addresses] of byDomain) {
    const resolved: { company: string; source: "website" | "domain" } = names.get(domain) || { company: stubFromDomain(domain), source: "domain" };
    if (resolved.source === "website") resolvedFromWebsite += 1;

    const extras = {
      country,
      email: addresses[0],
      source_url: input.sourceUrl || `https://${domain}`,
      note: addresses.length > 1
        ? `Worked back from ${addresses.length} addresses: ${addresses.join(", ")}`
        : `Worked back from ${addresses[0]}`,
    };
    // A site can title itself with something the directory will not accept as a
    // company name. The domain is still solid evidence that the company exists,
    // so fall back to its stub rather than losing the company over its title.
    let candidate = buildCandidate(resolved.company, domain, extras);
    if (!candidate && resolved.source === "website") {
      candidate = buildCandidate(stubFromDomain(domain), domain, extras);
      if (candidate) {
        resolvedFromWebsite -= 1;
        resolved.source = "domain";
      }
    }

    if (!candidate) {
      for (const email of addresses) {
        outcomes.push({ email, status: "unusable", reason: `${domain} is not a company domain we can research.` });
      }
      continue;
    }

    candidates.push(candidate);
    outcomes.push({ email: addresses[0], status: "resolved", domain, company: candidate.company_name, source: resolved.source });
    for (const email of addresses.slice(1)) {
      outcomes.push({ email, status: "merged", domain, company: candidate.company_name });
    }
  }

  return { candidates, outcomes, resolvedFromWebsite };
}
