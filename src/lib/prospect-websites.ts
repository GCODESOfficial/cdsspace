import "server-only";

import { fetchPublicPage } from "@/lib/sales-growth-research";

/**
 * Companies from a list of website addresses.
 *
 * Pasting a domain is the quickest way to add a company somebody just
 * mentioned, but a domain is not a name: "thirdcompany.co" tells a salesperson
 * nothing and reads badly in an email. Each address is opened and the site's
 * own title is used, so the company arrives called what it calls itself, with
 * the domain only as a fallback when the page will not say.
 */

/** Site furniture that is not part of a company's name. */
const TITLE_NOISE = /\s*[|–•-]\s*(home|homepage|official site|official website|welcome|landing page|index)\s*$/i;
const TAGLINE_SPLIT = /\s+[|–•]\s+|\s+-\s+/;
/**
 * Words that are a page's role, not a company's name.
 *
 * Plenty of sites title their front page "Homepage" before naming themselves,
 * and taking the first segment blindly put a newspaper into the directory as
 * "Homepage".
 */
const GENERIC_SEGMENT = /^(home|homepage|welcome|index|official site|official website|main page|start|landing|front page|home page)$/i;

export type WebsiteCandidateLine = { url: string; name: string; readName: boolean };

/** Every address in a pasted block, in order, without duplicates. */
export function websiteUrlsFrom(raw: string, limit = 60): string[] {
  const found: string[] = [];
  for (const line of String(raw || "").split(/[\s,;]+/)) {
    const value = line.replace(/^\s*(?:[-*•●]|\d+[.)])\s*/, "").trim().replace(/[.,;]+$/, "");
    if (!value) continue;
    const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    let host: string;
    try {
      const url = new URL(withScheme);
      if (!/\./.test(url.hostname)) continue;
      host = url.toString();
    } catch {
      continue;
    }
    if (found.some((entry) => entry === host)) continue;
    found.push(host);
    if (found.length >= limit) break;
  }
  return found;
}

function nameFromTitle(title: string, hostname: string) {
  const cleaned = String(title || "").replace(/\s+/g, " ").replace(TITLE_NOISE, "").trim();
  if (!cleaned) return "";
  // A title is often "Company | what they do". The first usable part is the
  // name: usable meaning it is not the page's role, and not so long that the
  // site is describing itself rather than naming itself.
  const segments = cleaned.split(TAGLINE_SPLIT).map((part) => part.trim()).filter(Boolean);
  const first = segments.find((segment) => {
    if (GENERIC_SEGMENT.test(segment)) return false;
    const words = segment.split(" ").length;
    return words <= 6 && segment.length <= 70;
  }) || "";
  if (!first) return "";
  // A title that is just the domain adds nothing.
  if (first.toLowerCase().replace(/\s/g, "") === hostname.replace(/^www\./, "").split(".")[0]) return first;
  return first;
}

function nameFromHost(hostname: string) {
  const label = hostname.replace(/^www\./, "").split(".")[0].replace(/[-_]+/g, " ").trim();
  return label.split(" ").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

/**
 * Reads each site and returns the lines the ordinary paste parser understands,
 * so websites join the directory through exactly the same path as any other
 * import rather than a second one that could drift from it.
 */
export async function companiesFromWebsites(raw: string, options: { country?: string | null; concurrency?: number } = {}) {
  const urls = websiteUrlsFrom(raw);
  const lines: WebsiteCandidateLine[] = [];
  const unreadable: string[] = [];

  const queue = [...urls];
  const workers = Array.from({ length: Math.min(options.concurrency || 6, Math.max(1, queue.length)) }, async () => {
    for (;;) {
      const url = queue.shift();
      if (!url) return;
      const hostname = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
      const page = await fetchPublicPage(url).catch(() => null);
      const fromTitle = page ? nameFromTitle(page.title, hostname) : "";
      if (!page) unreadable.push(url);
      lines.push({
        url,
        name: fromTitle || nameFromHost(hostname),
        readName: Boolean(fromTitle),
      });
    }
  });
  await Promise.all(workers);

  // Back into the order they were pasted in.
  lines.sort((a, b) => urls.indexOf(a.url) - urls.indexOf(b.url));

  return {
    urls,
    lines,
    unreadable,
    // What the paste parser reads: a name, then the address it came from.
    text: lines.map((line) => `${line.name}, ${line.url}`).join("\n"),
  };
}
