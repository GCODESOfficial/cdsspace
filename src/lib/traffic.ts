import "server-only";

import { createHash } from "crypto";

/**
 * Counting visits without keeping anything that identifies a visitor.
 *
 * The country comes from the edge, never from the browser: a client-supplied
 * country is a value anyone can type, and the old logger trusted it. The
 * visitor is a hash of the address, a server secret and the day, so the same
 * person is counted once per day and the hash is useless tomorrow.
 */

/** The region in the browser's language preference, as a last resort. */
function countryFromLanguage(headers: Headers) {
  const language = headers.get("accept-language") || "";
  const match = language.match(/[a-z]{2,3}-([A-Z]{2})\b/);
  return match ? match[1].toUpperCase() : null;
}

/**
 * The country the CDN already resolved, as ISO-3166 alpha-2.
 *
 * Behind a CDN this is exact. On a host that attaches no geo header, and in
 * local development, it falls back to the region in the browser's language so
 * the panel still names somewhere rather than filling with "Unknown".
 */
export function countryFromHeaders(headers: Headers): string | null {
  const candidates = [
    headers.get("x-vercel-ip-country"),
    headers.get("cf-ipcountry"),
    headers.get("cloudfront-viewer-country"),
    headers.get("x-country-code"),
    headers.get("x-geo-country"),
  ];
  const found = candidates.find((value) => typeof value === "string" && /^[A-Za-z]{2}$/.test(value.trim()));
  const code = found?.trim().toUpperCase();
  // Cloudflare answers T1 for Tor and XX when it cannot tell.
  if (code && code !== "XX" && code !== "T1") return code;
  return countryFromLanguage(headers);
}

function clientAddress(headers: Headers) {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || headers.get("cf-connecting-ip")?.trim() || "";
}

/**
 * A visitor, as a value that cannot be turned back into an address. It changes
 * daily, so it counts a return visit tomorrow as a new day's visit and cannot
 * be used to follow somebody over time.
 */
export function visitorHash(headers: Headers) {
  const address = clientAddress(headers);
  const agent = headers.get("user-agent") || "";
  if (!address && !agent) return null;
  const salt = process.env.TRAFFIC_HASH_SALT || process.env.CRON_SECRET || "cds-traffic";
  const day = new Date().toISOString().slice(0, 10);
  return createHash("sha256").update(`${salt}:${day}:${address}:${agent}`).digest("hex").slice(0, 32);
}

/** Crawlers and uptime checks are not website traffic. */
const BOT = /bot|crawler|spider|crawling|slurp|bingpreview|facebookexternalhit|preview|monitor|uptime|curl|wget|python-requests|headless|lighthouse|pingdom|gtmetrix|semrush|ahrefs|dataprovider|phantomjs|axios|node-fetch/i;

export function looksLikeBot(headers: Headers) {
  const agent = headers.get("user-agent") || "";
  return !agent || BOT.test(agent);
}

/** Only the host of a referrer is kept: the full URL can carry private detail. */
export function referrerHost(value: unknown) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
    return host.slice(0, 120) || null;
  } catch {
    return null;
  }
}

/** A site path, without query or fragment, which can carry personal detail. */
export function visitPath(value: unknown) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw.startsWith("/")) return "/";
  return raw.split("?")[0].split("#")[0].slice(0, 200) || "/";
}

/**
 * What the visit was made on, read from the user agent on the server.
 *
 * A user agent is a guess by nature, so this keeps to the three answers a
 * design studio acts on: the kind of device, the browser, and the system.
 * Anything it cannot place is left null rather than guessed at.
 */
export function deviceFromHeaders(headers: Headers) {
  const agent = headers.get("user-agent") || "";
  // Client hints are the browser's own answer, so they are preferred over
  // reading the user agent string, which every browser lies in.
  const hintedPlatform = (headers.get("sec-ch-ua-platform") || "").replace(/"/g, "").trim();
  const hintedMobile = headers.get("sec-ch-ua-mobile");
  const hintedBrands = headers.get("sec-ch-ua") || "";

  if (!agent && !hintedPlatform && !hintedBrands) return { deviceType: null, browser: null, os: null };

  const tablet = /\b(ipad|tablet|playbook|silk)\b/i.test(agent) || (/android/i.test(agent) && !/mobile/i.test(agent));
  const mobile = /\b(iphone|ipod|android.+mobile|windows phone|blackberry|bb10|opera mini|iemobile)\b/i.test(agent);
  const deviceType = tablet
    ? "tablet"
    : mobile || hintedMobile === "?1"
      ? "mobile"
      : "desktop";

  // Order matters: Edge and Opera both claim Chrome, and Chrome claims Safari.
  const browser =
    /\bedg(e|a|ios)?\//i.test(agent) ? "Edge"
    : /\b(opr|opera)\//i.test(agent) ? "Opera"
    : /\bsamsungbrowser\//i.test(agent) ? "Samsung Internet"
    : /\bfirefox|fxios\//i.test(agent) ? "Firefox"
    : /\bchrome|crios\//i.test(agent) ? "Chrome"
    : /\bsafari\//i.test(agent) ? "Safari"
    // The hint lists every brand the browser claims; the one that is not
    // "Chromium" or a greased placeholder is the real product name.
    : hintedBrands
        .split(",")
        .map((entry) => entry.split(";")[0].replace(/"/g, "").trim())
        .find((brand) => brand && !/^(chromium|not.a.brand|not\/a\)brand)$/i.test(brand)) || null;

  const os =
    /windows nt/i.test(agent) ? "Windows"
    : /\b(iphone|ipad|ipod|ios)\b/i.test(agent) ? "iOS"
    : /mac os x/i.test(agent) ? "macOS"
    : /android/i.test(agent) ? "Android"
    : /\b(cros)\b/i.test(agent) ? "ChromeOS"
    : /linux/i.test(agent) ? "Linux"
    : hintedPlatform || null;

  return { deviceType, browser, os };
}
