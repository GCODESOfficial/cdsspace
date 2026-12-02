/**
 * Walking a company's own website for the addresses it publishes.
 *
 * Search engines were the way this worked, and they are a poor one. They
 * answer a request that names itself honestly with very little, the free tiers
 * of the APIs that would answer properly are a hundred queries a day, and
 * either way the answer is somebody else's index of the site rather than the
 * site. SunCoke's contact page is a good example: the URL a search engine
 * gives for it returns 404 to us, while the page is plainly reachable by
 * following a link from their homepage.
 *
 * So this reads the site itself. It starts at the homepage, follows the links
 * a person would follow, and collects every address it passes. No index, no
 * key, no quota, and the answer comes from the company rather than from a
 * third party's memory of it.
 *
 * It behaves like a guest. It asks robots.txt first and obeys it, it says who
 * it is, it fetches a few pages at a time rather than all at once, and it
 * stops at a page count and a clock. A crawler that ignores those is the
 * reason sites start blocking crawlers.
 */
import "server-only";

import { fetchPublicPage, fetchPublicText } from "@/lib/sales-growth-research";

export type CrawledEmail = {
  email: string;
  /** The page it was read from. */
  source: string;
  /** How it was written: a mailto link, plain text, or obfuscated. */
  how: "mailto" | "text" | "obfuscated";
};

export type CrawlReport = {
  emails: CrawledEmail[];
  visited: string[];
  /** Pages robots.txt told us not to open. */
  disallowed: number;
  /** Why it stopped: finished the site, ran out of pages, or ran out of time. */
  stopped: "complete" | "page_limit" | "time_limit";
};

/**
 * Pages most likely to carry an address, visited before anything else.
 *
 * The keyword can sit anywhere in a path segment, not just at the start of
 * one. SunCoke publish theirs at /en/about-us/corporate-contact, and a
 * pattern anchored to a slash reads that as an ordinary page, puts it behind
 * two dozen others and never reaches it.
 */
const PRIORITY_PATH = /(^|[/\-_])(contact|contacts|about|team|people|leadership|management|staff|directors|board|impressum|support|help|customer[-_]?service|customer[-_]?care|careers?|jobs|vacancies|recruit|press|media|newsroom|investor|investors|enquir\w*|sales|offices?|locations?|branches|reach[-_]?us|get[-_]?in[-_]?touch)([/\-_.]|$)/i;

/** Pages that never carry one and cost time: archives, filters, carts. */
const SKIP_PATH = /\/(wp-content|wp-includes|wp-json|cdn-cgi|assets?|static|images?|img|css|js|fonts?|feed|rss|amp|cart|checkout|basket|login|signin|signup|register|account|search|tag|tags|category|categories|archive|page\/\d+|\d{4}\/\d{2})(\/|$)/i;

const SKIP_EXTENSION = /\.(jpe?g|png|gif|svg|webp|avif|ico|css|js|mjs|json|xml|zip|gz|rar|mp4|mp3|avi|mov|woff2?|ttf|eot|exe|dmg)(\?|$)/i;

/**
 * Addresses written to defeat a scraper.
 *
 * A company that writes "sales [at] acme [dot] com" wants a person to reach
 * them and a robot not to. Reading it is a judgement call: the address is
 * published, on their own site, for the purpose of being contacted, and the
 * result records that it was written that way so a person can see it.
 *
 * The separators have to be real ones. A first attempt accepted a bare "at"
 * and turned translation.css into transl@ion.css, module-stats.css into
 * module-st@s.css, and filled the results with sixty of them. So "at" counts
 * only inside brackets, and a spaced "at" must be a word on its own with the
 * matching "dot" written the same way. Everything else is a word that happens
 * to contain those letters, which is most words.
 */
const BRACKETED_AT = String.raw`(?:\s*[\[\(\{]\s*(?:at|@)\s*[\]\)\}]\s*)`;
const SPACED_AT = String.raw`(?:\s+at\s+)`;
const BRACKETED_DOT = String.raw`(?:\s*[\[\(\{]\s*(?:dot|\.)\s*[\]\)\}]\s*)`;
const SPACED_DOT = String.raw`(?:\s+dot\s+)`;
const LOCAL = String.raw`([a-z0-9][a-z0-9._%+-]{0,63})`;
const HOST = String.raw`([a-z0-9][a-z0-9-]{0,62})`;
const TLD = String.raw`([a-z]{2,24})`;

const OBFUSCATED = [
  // sales [at] acme [dot] com, and the bracketed mixtures of it.
  new RegExp(`${LOCAL}${BRACKETED_AT}${HOST}(?:${BRACKETED_DOT}|\\.)${TLD}`, "gi"),
  // sales at acme dot com, where both separators are spelled out as words.
  new RegExp(`${LOCAL}${SPACED_AT}${HOST}${SPACED_DOT}${TLD}`, "gi"),
];

const PLAIN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/**
 * Undoes the escaping a page ships its JSON with.
 *
 * The same trick that hid customerservice@yesway.com inside Facebook's page
 * is used by ordinary sites: an address written into a script tag as
 * "sales@acme.com" is invisible to every pattern that looks for an at
 * sign.
 */
function decodeEscapes(html: string): string {
  return html
    .replace(/\\u([0-9a-fA-F]{4})/g, (whole, hex) => {
      const code = parseInt(hex, 16);
      return code >= 0x20 && code !== 0x7f ? String.fromCharCode(code) : whole;
    })
    .replace(/&#(\d{1,5});/g, (whole, decimal) => {
      const code = Number(decimal);
      return code >= 0x20 && code !== 0x7f ? String.fromCharCode(code) : whole;
    })
    .replace(/&#x([0-9a-fA-F]{2,4});/g, (whole, hex) => {
      const code = parseInt(hex, 16);
      return code >= 0x20 && code !== 0x7f ? String.fromCharCode(code) : whole;
    })
    .replace(/\\\//g, "/");
}

/** The registrable part of a host, so subdomains count as the same company. */
function baseDomain(host: string): string {
  const parts = host.replace(/^www\./, "").toLowerCase().split(".");
  if (parts.length <= 2) return parts.join(".");
  // Two-part public suffixes such as .co.uk and .com.ng.
  const last = parts.slice(-2).join(".");
  if (/^(co|com|net|org|gov|edu|ac|or|ne)\.[a-z]{2}$/.test(last)) return parts.slice(-3).join(".");
  return last;
}

/**
 * What robots.txt forbids, for everyone or for us by name.
 *
 * Only Disallow is read, and only from the groups that apply to us. A missing
 * or unreadable file means no restrictions, which is what the standard says
 * it means.
 */
async function readRobots(origin: string): Promise<string[]> {
  try {
    const body = await fetchPublicText(`${origin}/robots.txt`, 200_000);
    const lines = body.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim()).filter(Boolean);
    const rules: string[] = [];
    let applies = false;
    for (const line of lines) {
      const [rawField, ...rest] = line.split(":");
      const field = rawField.trim().toLowerCase();
      const value = rest.join(":").trim();
      if (field === "user-agent") {
        applies = value === "*" || /cdsspace/i.test(value);
        continue;
      }
      if (applies && field === "disallow" && value) rules.push(value);
    }
    return rules;
  } catch {
    return [];
  }
}

function blockedByRobots(path: string, rules: string[]): boolean {
  return rules.some((rule) => {
    if (rule === "/") return true;
    // Only the prefix form is honoured, which is the part every site relies on.
    const prefix = rule.replace(/\*.*$/, "");
    return prefix.length > 1 && path.startsWith(prefix);
  });
}

/**
 * Cloudflare's email protection, decoded.
 *
 * Sites behind Cloudflare can have it rewrite every address into
 * data-cfemail="662f0810..." with the text replaced by "[email protected]".
 * It is the same idea as writing "sales [at] acme [dot] com": a deterrent
 * aimed at scrapers, applied to an address the company publishes so that
 * people can contact them. SunCoke's entire contact section is written this
 * way, which is why a crawl of thirty of their pages found nothing at all.
 *
 * The encoding is the first byte as a key and every later byte exclusive-ored
 * with it. Anything that does not decode to an address is discarded.
 */
function decodeCloudflareEmail(hex: string): string {
  if (!/^[0-9a-f]{6,}$/i.test(hex) || hex.length % 2) return "";
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let index = 2; index < hex.length; index += 2) {
    const code = parseInt(hex.slice(index, index + 2), 16) ^ key;
    if (code < 0x20 || code > 0x7e) return "";
    out += String.fromCharCode(code);
  }
  return out;
}

/** Addresses on one page, however they were written. */
function readEmails(html: string, text: string, source: string): CrawledEmail[] {
  const found = new Map<string, CrawledEmail>();
  const keep = (raw: string, how: CrawledEmail["how"]) => {
    const email = raw.toLowerCase().trim().replace(/^mailto:/, "").split("?")[0];
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return;
    if (!found.has(email)) found.set(email, { email, source, how });
  };

  for (const match of html.matchAll(/mailto:([^"'>?\s]+)/gi)) {
    try { keep(decodeURIComponent(match[1]), "mailto"); } catch { keep(match[1], "mailto"); }
  }

  // Cloudflare's rewrite, in both the places it leaves the address: the
  // attribute on the span and the fragment on the link around it.
  for (const match of html.matchAll(/data-cfemail="([0-9a-fA-F]+)"/gi)) {
    keep(decodeCloudflareEmail(match[1]), "obfuscated");
  }
  for (const match of html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)/gi)) {
    keep(decodeCloudflareEmail(match[1]), "obfuscated");
  }

  const decoded = decodeEscapes(`${html}\n${text}`);
  for (const match of decoded.match(PLAIN) || []) keep(match, "text");

  for (const pattern of OBFUSCATED) {
    for (const match of decoded.matchAll(pattern)) {
      keep(`${match[1]}@${match[2]}.${match[3]}`, "obfuscated");
    }
  }
  return Array.from(found.values());
}

/** Where to look first: the sitemap's contact-ish pages, if it has one. */
async function sitemapSeeds(origin: string, limit: number): Promise<string[]> {
  try {
    const body = await fetchPublicText(`${origin}/sitemap.xml`, 1_000_000);
    const urls = Array.from(body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi), (match) => match[1]);
    return urls.filter((url) => PRIORITY_PATH.test(url)).slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Crawls a company's site and returns the addresses it publishes.
 *
 * Breadth first, with the pages that usually carry an address pulled to the
 * front of the queue, so a site that is bigger than the page budget still
 * gives up its contact page early.
 */
export async function crawlSiteForEmails(input: {
  website: string;
  /** How many pages at most. Each is a real request to somebody's server. */
  maxPages?: number;
  budgetMs?: number;
  /** Follow links to subdomains of the same company. */
  includeSubdomains?: boolean;
}): Promise<CrawlReport> {
  const maxPages = Math.min(Math.max(input.maxPages ?? 25, 1), 80);
  const deadline = Date.now() + Math.max(10_000, input.budgetMs ?? 45_000);
  const includeSubdomains = input.includeSubdomains !== false;

  let start: URL;
  try {
    start = new URL(/^https?:\/\//i.test(input.website) ? input.website : `https://${input.website}`);
  } catch {
    return { emails: [], visited: [], disallowed: 0, stopped: "complete" };
  }

  const origin = `${start.protocol}//${start.host}`;
  const base = baseDomain(start.hostname);
  const rules = await readRobots(origin);

  const queue: string[] = [start.toString()];
  for (const seed of await sitemapSeeds(origin, 10)) queue.push(seed);

  const seen = new Set<string>();
  const visited: string[] = [];
  const emails = new Map<string, CrawledEmail>();
  let disallowed = 0;
  let stopped: CrawlReport["stopped"] = "complete";

  /**
   * The key a page is remembered by, which is not the address it is fetched
   * at. Stripping a trailing slash is right for telling two links apart and
   * wrong for asking the server, because /contact and /contact/ are the same
   * page to us and different requests to some servers.
   */
  const keyFor = (url: string) => url.split("#")[0].replace(/\/$/, "").toLowerCase() || url;

  while (queue.length) {
    if (visited.length >= maxPages) { stopped = "page_limit"; break; }
    if (Date.now() > deadline) { stopped = "time_limit"; break; }

    // Contact-ish pages first, whatever order they were found in.
    queue.sort((a, b) => Number(PRIORITY_PATH.test(b)) - Number(PRIORITY_PATH.test(a)));
    const next = queue.shift();
    if (!next) break;
    const key = keyFor(next);
    if (seen.has(key)) continue;
    seen.add(key);

    let target: URL;
    try { target = new URL(next); } catch { continue; }
    if (blockedByRobots(target.pathname, rules)) { disallowed += 1; continue; }

    try {
      const page = await fetchPublicPage(target.toString());
      visited.push(page.url);
      for (const found of readEmails(page.html, page.text, page.url)) {
        if (!emails.has(found.email)) emails.set(found.email, found);
      }

      for (const link of page.links) {
        let parsed: URL;
        try { parsed = new URL(link, page.url); } catch { continue; }
        if (!/^https?:$/.test(parsed.protocol)) continue;
        const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
        const sameCompany = includeSubdomains
          ? baseDomain(host) === base
          : host === start.hostname.replace(/^www\./, "").toLowerCase();
        if (!sameCompany) continue;
        if (SKIP_EXTENSION.test(parsed.pathname) || SKIP_PATH.test(parsed.pathname)) continue;
        // Queued as it was written, remembered in its normalised form.
        const candidate = parsed.toString().split("#")[0];
        if (!seen.has(keyFor(candidate)) && queue.length < maxPages * 4) queue.push(candidate);
      }
    } catch {
      // A page that will not load is ordinary. Keep going.
    }
  }

  return { emails: Array.from(emails.values()), visited, disallowed, stopped };
}
