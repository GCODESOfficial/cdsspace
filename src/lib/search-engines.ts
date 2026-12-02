/**
 * Asking more than one search engine.
 *
 * Everything that looks things up here went through Bing's RSS feed and
 * nothing else. When Bing answers thinly, which it often does for a company
 * nobody writes about, the result was no addresses at all rather than a
 * second opinion. Searching Google for suncoke.com returns six real addresses
 * in the snippets alone, and we were finding none.
 *
 * Three engines, merged. The first result for a page wins, so an address
 * found by two engines is recorded once, and an engine that is down or rate
 * limited costs nothing but its own timeout. Mojeek was tried and dropped:
 * it serves a block page to anything that is not a browser, and shipping a
 * parser for a page that never arrives is worse than not asking it.
 *
 * Google and Brave are included properly or not at all. Fetching
 * google.com/search directly returns a consent page or a captcha to anything
 * that is not a browser, and the way past that is to claim to be one, which
 * is a lie told to get around a control somebody put there deliberately. So
 * the only route taken here is their APIs, which need a key. Without keys
 * those engines stay silent and the open endpoints carry the search; adding
 * a key later turns them on with no other change.
 *
 * This matters more than it looks. The open endpoints answer a request that
 * names itself honestly with very little, and sometimes with nothing, so a
 * search that finds no address may mean the engines would not say rather
 * than that the company has none. A key is the difference between a search
 * that works and one that is hoping.
 */
import "server-only";

export type EngineResult = { title: string; url: string; description: string; domain: string };

const TIMEOUT_MS = 9_000;

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function stripTags(value: string): string {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function getText(url: string, userAgent: string, accept: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": userAgent, Accept: accept, "Accept-Language": "en" },
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Bing's RSS feed. The one this started with, kept because it is reliable. */
async function bing(query: string, userAgent: string): Promise<EngineResult[]> {
  const url = new URL("https://www.bing.com/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "rss");
  const xml = await getText(url.toString(), userAgent, "application/rss+xml,application/xml");
  if (!xml) return [];
  const results: EngineResult[] = [];
  for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const body = item[1];
    const title = stripTags(body.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "");
    const link = stripTags(body.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "");
    const description = stripTags(body.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || "");
    const domain = domainOf(link);
    if (title && domain) results.push({ title, url: link, description, domain });
  }
  return results;
}

/**
 * DuckDuckGo's plain HTML endpoint.
 *
 * Meant for browsers without JavaScript, so it answers a simple request and
 * returns the snippet text, which is where most addresses are found. On the
 * query shapes that matter here it is the best of them: a search for
 * suncoke.com returns their corporate contact, their Brazil office and their
 * Phoenix subsidiary, which is what Google returns and what Bing does not.
 *
 * Links and snippets are read separately and paired by position. Matching
 * them in one pass means a pattern that runs from one result into the next,
 * and that is how a search for a coke producer came back about a web browser.
 */
async function duckduckgo(query: string, userAgent: string): Promise<EngineResult[]> {
  const url = new URL("https://html.duckduckgo.com/html/");
  url.searchParams.set("q", query);
  const html = await getText(url.toString(), userAgent, "text/html");
  if (!html) return [];

  const links = [...html.matchAll(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  const snippets = [...html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];

  const results: EngineResult[] = [];
  links.forEach((match, index) => {
    let link = match[1];
    // Results are wrapped in a redirect carrying the real address in uddg.
    const wrapped = /[?&]uddg=([^&]+)/.exec(link);
    if (wrapped) { try { link = decodeURIComponent(wrapped[1]); } catch { /* keep the wrapper */ } }
    if (link.startsWith("//")) link = `https:${link}`;
    const title = stripTags(match[2]);
    const domain = domainOf(link);
    if (!title || !domain) return;
    results.push({ title, url: link, description: stripTags(snippets[index]?.[1] || "").slice(0, 400), domain });
  });
  return results;
}

/**
 * Google, through their Programmable Search API.
 *
 * Skipped when no key is configured. Fetching google.com/search instead would
 * return a consent page or a captcha to anything without a browser, so the
 * only honest way in is the API. Without a key this engine is silent and the
 * others carry the search; adding the key later turns it on with no other
 * change.
 */
async function google(query: string, userAgent: string): Promise<EngineResult[]> {
  const key = process.env.GOOGLE_SEARCH_KEY || process.env.GOOGLE_CSE_KEY;
  const cx = process.env.GOOGLE_SEARCH_CX || process.env.GOOGLE_CSE_CX;
  if (!key || !cx) return [];
  const url = new URL("https://www.googleapis.com/customsearch/v1");
  url.searchParams.set("key", key);
  url.searchParams.set("cx", cx);
  url.searchParams.set("q", query);
  url.searchParams.set("num", "10");
  const body = await getText(url.toString(), userAgent, "application/json");
  if (!body) return [];
  try {
    const payload = JSON.parse(body) as { items?: Array<{ title?: string; link?: string; snippet?: string }> };
    return (payload.items || [])
      .map((item) => ({
        title: stripTags(String(item.title || "")),
        url: String(item.link || ""),
        description: stripTags(String(item.snippet || "")),
        domain: domainOf(String(item.link || "")),
      }))
      .filter((entry) => entry.title && entry.domain);
  } catch {
    return [];
  }
}

/**
 * Brave's Search API. Like Google's, it needs a key and is skipped without one.
 */
async function brave(query: string, userAgent: string): Promise<EngineResult[]> {
  const key = process.env.BRAVE_SEARCH_KEY;
  if (!key) return [];
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", "10");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": userAgent, Accept: "application/json", "X-Subscription-Token": key },
    });
    if (!response.ok) return [];
    const payload = await response.json() as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
    return (payload.web?.results || [])
      .map((item) => ({
        title: stripTags(String(item.title || "")),
        url: String(item.url || ""),
        description: stripTags(String(item.description || "")),
        domain: domainOf(String(item.url || "")),
      }))
      .filter((entry) => entry.title && entry.domain);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export const ENGINE_NAMES = ["google", "brave", "duckduckgo", "bing"] as const;

/** Whether Google is actually available, for anything that wants to say so. */
export function googleSearchConfigured(): boolean {
  return Boolean((process.env.GOOGLE_SEARCH_KEY || process.env.GOOGLE_CSE_KEY)
    && (process.env.GOOGLE_SEARCH_CX || process.env.GOOGLE_CSE_CX));
}

/**
 * Which engines can actually answer, so a screen can say why a search found
 * nothing instead of leaving somebody to assume the company has no address.
 */
export function enginesAvailable(): { keyed: string[]; unkeyed: string[] } {
  const keyed: string[] = [];
  if (googleSearchConfigured()) keyed.push("google");
  if (process.env.BRAVE_SEARCH_KEY) keyed.push("brave");
  return { keyed, unkeyed: ["duckduckgo", "bing"] };
}

/**
 * One query, every engine, merged.
 *
 * They run together rather than in turn: the slowest decides how long this
 * takes either way, and asking one at a time would multiply that by four.
 * The first engine to return a page keeps it, so a result found by three
 * engines appears once rather than three times.
 */
export async function searchEveryEngine(query: string, limit: number, userAgent: string): Promise<EngineResult[]> {
  const trimmed = query.slice(0, 240);
  // Order matters on the merge, not on the asking: the first engine to
  // return a page keeps it, so the one that answers these questions best
  // sets the order and the others fill in behind it. DuckDuckGo is ahead of
  // Bing because Bing answers a query like "suncoke.com emails for contact"
  // with domain resale listings.
  const settled = await Promise.allSettled([
    google(trimmed, userAgent),
    brave(trimmed, userAgent),
    duckduckgo(trimmed, userAgent),
    bing(trimmed, userAgent),
  ]);

  const merged: EngineResult[] = [];
  const seen = new Set<string>();
  // Taken engine by engine rather than interleaved, so the best engine's
  // ordering survives and the others fill in behind it.
  for (const outcome of settled) {
    if (outcome.status !== "fulfilled") continue;
    for (const result of outcome.value) {
      const key = result.url.replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(result);
    }
  }
  return merged.slice(0, limit);
}
