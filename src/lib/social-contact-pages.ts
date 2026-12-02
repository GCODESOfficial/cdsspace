/**
 * Reading the contact panel a company fills in on its social profiles.
 *
 * A company that never puts an address on its website will often have typed
 * one into Facebook's "Contact info" box, because that form asks for it
 * directly. Yesway is the case that prompted this: their site yields only
 * rewards@yesway.com, and their Facebook page carries
 * customerservice@yesway.com, which is the address a customer would actually
 * get a reply from.
 *
 * It was not that the page was unreachable. Facebook serves that panel in the
 * logged-out HTML, but writes the address as "customerservice@yesway.com"
 * inside its embedded JSON, so every email pattern we had looked straight past
 * it. Unescaping first is the whole trick.
 *
 * What each platform actually gives a server-side fetch, measured rather than
 * assumed:
 *   Facebook  the contact panel, reliably, once unescaped.
 *   YouTube   the channel description, which sometimes carries an address. The
 *             "View email address" button is captcha-gated and stays shut.
 *   X         the bio only. An address there is rare but costs nothing to read.
 *   LinkedIn  nothing. It answers 403 to anything without a session, and no
 *             amount of pretending otherwise changes that.
 */
import "server-only";

import { fetchPublicPage } from "@/lib/sales-growth-research";

export type SocialPlatform = "facebook" | "linkedin" | "x" | "youtube" | "instagram" | "tiktok";

export type SocialContactRead = {
  platform: SocialPlatform;
  /** The page actually opened. */
  url: string;
  /** Addresses the platform labelled as the profile's contact email. */
  declared: string[];
  /** Addresses found anywhere else on the profile, such as in a bio. */
  mentioned: string[];
  /** Why nothing came back, when nothing did. Shown to the person searching. */
  note: string;
};

const HOSTS: Array<{ platform: SocialPlatform; test: RegExp }> = [
  { platform: "facebook", test: /(^|\.)(facebook|fb)\.com$/i },
  { platform: "linkedin", test: /(^|\.)linkedin\.com$/i },
  { platform: "x", test: /(^|\.)(twitter|x)\.com$/i },
  { platform: "youtube", test: /(^|\.)(youtube\.com|youtu\.be)$/i },
  { platform: "instagram", test: /(^|\.)instagram\.com$/i },
  { platform: "tiktok", test: /(^|\.)tiktok\.com$/i },
];

/** Which platform a link belongs to, or null if it is an ordinary page. */
export function platformFor(url: string): SocialPlatform | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return HOSTS.find((entry) => entry.test.test(host))?.platform || null;
  } catch {
    return null;
  }
}

/**
 * Paths that are a profile rather than something on a profile.
 *
 * facebook.com/YeswayStores is the company. facebook.com/photo,
 * /sharer, /groups and the rest are not, and following them would be reading
 * someone else's page under the company's name.
 */
const NOT_A_PROFILE = /^\/(photo|photos|video|videos|watch|sharer|share|groups|events|marketplace|hashtag|search|login|help|policies|legal|privacy|terms|pages\/category|p\/|reel|reels|story|stories|status|intent|i\/|home|feed|explore|results|channel\/UC[^/]*\/(community|playlists))/i;

/**
 * The page on a profile that carries the contact panel.
 *
 * Returns null when the link is not a profile we can read, so a caller never
 * has to decide that for itself.
 */
export function contactUrlFor(profileUrl: string): { platform: SocialPlatform; url: string } | null {
  const platform = platformFor(profileUrl);
  if (!platform) return null;
  let parsed: URL;
  try { parsed = new URL(profileUrl); } catch { return null; }
  const path = parsed.pathname.replace(/\/+$/, "");
  if (!path || path === "/") return null;
  if (NOT_A_PROFILE.test(path)) return null;

  // Query strings on these links are tracking parameters, never routing.
  parsed.search = "";
  parsed.hash = "";

  if (platform === "facebook") {
    parsed.hostname = "www.facebook.com";
    parsed.pathname = `${path}/about`;
    return { platform, url: parsed.toString() };
  }
  if (platform === "youtube") {
    parsed.hostname = "www.youtube.com";
    parsed.pathname = `${path}/about`;
    return { platform, url: parsed.toString() };
  }
  if (platform === "x" || platform === "instagram" || platform === "tiktok") {
    return { platform, url: parsed.toString() };
  }
  // LinkedIn refuses a request without a session, so it is not opened at all
  // rather than spending the budget to be told so.
  return null;
}

/** A LinkedIn company or person page, rather than a post or a share link. */
export function isLinkedInProfile(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)linkedin\.com$/i.test(parsed.hostname)) return false;
    return /^\/(company|school|showcase|in)\/[^/]+/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Turns the escapes a page embeds its JSON with back into characters.
 *
 * This is the reason the address was invisible. Facebook writes "@" as
 * @ and "/" as \/ inside the JSON it ships in the page, so the text is
 * there and no email pattern matches it.
 */
export function decodeEmbeddedEscapes(html: string): string {
  return html
    .replace(/\\u([0-9a-fA-F]{4})/g, (whole, hex) => {
      const code = parseInt(hex, 16);
      // Control characters would only corrupt the text we are about to scan.
      return code >= 0x20 && code !== 0x7f ? String.fromCharCode(code) : whole;
    })
    .replace(/\\\//g, "/");
}

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/**
 * Addresses the platform itself labelled as the profile's contact email.
 *
 * Facebook tags the field, which makes this the strongest evidence available
 * anywhere in the search: not an address that appears on a page about the
 * company, but the one the company typed into a box labelled "Email".
 */
function declaredEmails(decoded: string): string[] {
  const found = new Set<string>();
  const tagged = /"text":"([^"]{3,160})"\}[^{}]{0,200}?"field_type":"profile_email"/g;
  for (const match of decoded.matchAll(tagged)) {
    for (const email of match[1].match(EMAIL) || []) found.add(email.toLowerCase());
  }
  return Array.from(found);
}

/** Noise every one of these pages carries: the platform's own infrastructure. */
const PLATFORM_NOISE = /@(facebook|fb|fbcdn|instagram|twitter|x|twimg|youtube|ytimg|google|gstatic|tiktok|linkedin|licdn|sentry|example|domain|email)\./i;

function mentionedEmails(decoded: string): string[] {
  const found = new Set<string>();
  for (const email of decoded.match(EMAIL) || []) {
    const value = email.toLowerCase();
    if (PLATFORM_NOISE.test(value)) continue;
    if (/\.(png|jpe?g|gif|svg|webp|js|css)$/i.test(value)) continue;
    found.add(value);
  }
  return Array.from(found);
}

/**
 * Opens one social profile and reads whatever contact details it publishes.
 *
 * Never throws: a profile that is gone, renamed or gated is an ordinary
 * outcome here, and it must not stop the rest of the search.
 */
export async function readSocialContacts(profileUrl: string): Promise<SocialContactRead | null> {
  const target = contactUrlFor(profileUrl);
  if (!target) {
    // LinkedIn is reported rather than skipped. Saying nothing about it reads
    // as "they have no LinkedIn", which is a different and wrong answer.
    if (platformFor(profileUrl) === "linkedin" && isLinkedInProfile(profileUrl)) {
      return {
        platform: "linkedin",
        url: profileUrl,
        declared: [],
        mentioned: [],
        note: "LinkedIn refuses to serve company pages without a signed-in session, so it could not be read.",
      };
    }
    return null;
  }

  try {
    const page = await fetchPublicPage(target.url);
    const decoded = decodeEmbeddedEscapes(`${page.html}\n${page.text}`);
    const declared = declaredEmails(decoded);
    const mentioned = mentionedEmails(decoded).filter((email) => !declared.includes(email));
    const note = declared.length
      ? "Taken from the contact box on their profile."
      : mentioned.length
        ? "Found on their profile, though not in its contact box."
        : "Their profile is readable and publishes no address.";
    return { platform: target.platform, url: target.url, declared, mentioned, note };
  } catch {
    return {
      platform: target.platform,
      url: target.url,
      declared: [],
      mentioned: [],
      note: "Their profile could not be opened.",
    };
  }
}
