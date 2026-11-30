import "server-only";

import crypto from "node:crypto";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { verifyAdminCookie } from "@/lib/admin-session-cookie";
import { TEAM_SESSION_COOKIE } from "@/lib/team-auth";

/**
 * Who opened a proposal, on what, from where, and for how long.
 *
 * Every opening of the public link is recorded as a visit. A link-preview bot
 * (WhatsApp, Slack, LinkedIn and the like) fetching the page because someone
 * pasted the link is kept, because "it was shared on WhatsApp" is worth
 * knowing, but it is not a view. Neither is someone signed in to CDS Space
 * checking their own proposal. Only the client's own openings count.
 *
 * Location comes from the visitor's network address, looked up after the page
 * has been sent so the client never waits for it. The address itself is not
 * stored: only a one-way hash, to tell repeat visits from one device apart.
 */

export type ProposalVisit = {
  id: string;
  kind: "client" | "internal" | "preview" | "scanner";
  viewed_at: string;
  last_seen_at: string;
  seconds_active: number;
  max_depth: number;
  device_type: string | null;
  os_name: string | null;
  browser_name: string | null;
  bot_name: string | null;
  visitor_key: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  country_code: string | null;
  network: string | null;
  timezone: string | null;
  language: string | null;
  screen: string | null;
  referrer: string | null;
};

const BOTS: Array<[RegExp, string]> = [
  [/WhatsApp/i, "WhatsApp"], [/facebookexternalhit|Facebot|meta-externalagent/i, "Facebook or Instagram"],
  [/LinkedInBot/i, "LinkedIn"], [/Slackbot|Slack-ImgProxy/i, "Slack"], [/Twitterbot/i, "X"],
  [/TelegramBot/i, "Telegram"], [/Discordbot/i, "Discord"], [/SkypeUriPreview|Teams/i, "Microsoft Teams"],
  [/Applebot/i, "Apple"], [/Googlebot|Google-InspectionTool|GoogleOther|APIs-Google/i, "Google"],
  [/bingbot|BingPreview|msnbot/i, "Bing"], [/Pinterest/i, "Pinterest"], [/redditbot/i, "Reddit"],
  [/Embedly|Iframely|vkShare|Snapchat|Viber|Line\//i, "Link preview"],
  [/Outlook-iOS-Android|Microsoft Office|MSOffice|ms-office|Mimecast|Proofpoint|Barracuda|safelinks/i, "Email security scanner"],
  [/bot|crawler|spider|preview|curl|wget|python-requests|HeadlessChrome|node-fetch|axios/i, "Automated"],
];

export function describeUserAgent(userAgent: string) {
  const ua = userAgent || "";
  const bot = BOTS.find(([pattern]) => pattern.test(ua))?.[1] || null;
  const device_type = /iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua) ? "tablet"
    : /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua) ? "phone"
      : ua ? "desktop" : null;
  const os_name = /Windows NT 10/i.test(ua) ? "Windows" : /Windows/i.test(ua) ? "Windows"
    : /iPhone|iPod/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ? "iPad"
      : /Android/i.test(ua) ? "Android" : /CrOS/i.test(ua) ? "ChromeOS"
        : /Mac OS X|Macintosh/i.test(ua) ? "Mac" : /Linux/i.test(ua) ? "Linux" : null;
  const browser_name = /Edg(e|A|iOS)?\//i.test(ua) ? "Edge" : /OPR\/|Opera/i.test(ua) ? "Opera"
    : /SamsungBrowser/i.test(ua) ? "Samsung Internet" : /FBAN|FBAV|Instagram/i.test(ua) ? "Facebook in-app"
      : /LinkedInApp/i.test(ua) ? "LinkedIn in-app" : /CriOS|Chrome\//i.test(ua) ? "Chrome"
        : /FxiOS|Firefox\//i.test(ua) ? "Firefox" : /Safari\//i.test(ua) ? "Safari" : null;
  return { bot, device_type, os_name, browser_name };
}

export function clientIp(headers: Headers) {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim() || "";
}

export function isPrivateIp(ip: string) {
  return !ip || /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fc|fd|fe80)/i.test(ip);
}

/** Signed in to CDS Space: our own look at our own proposal. */
export async function isInternalVisitor(cookieValue: (name: string) => string | undefined) {
  if (verifyAdminCookie(cookieValue("admin_session"))) return true;
  const teamToken = cookieValue(TEAM_SESSION_COOKIE);
  if (!teamToken) return false;
  const session = await glashMaybeOne<{ id: string }>(
    `select id from public.team_device_sessions where session_token = $1 and revoked_at is null and expires_at > now() limit 1`,
    [teamToken],
  ).catch(() => null);
  return Boolean(session);
}

/**
 * Records one opening. Returns the visit id the page hands to its beacon, and
 * whether the opening counts as a client view.
 */
export async function recordProposalVisit(input: {
  proposalId: string;
  headers: Headers;
  cookie: (name: string) => string | undefined;
}) {
  const userAgent = input.headers.get("user-agent") || "";
  const described = describeUserAgent(userAgent);
  const internal = !described.bot && await isInternalVisitor(input.cookie);
  const kind: ProposalVisit["kind"] = described.bot ? "preview" : internal ? "internal" : "client";
  const ip = clientIp(input.headers);
  const visitorKey = ip || userAgent
    ? crypto.createHash("sha256").update(`${ip}|${userAgent}|${input.proposalId}`).digest("hex").slice(0, 24)
    : null;
  const referrer = (input.headers.get("referer") || "").slice(0, 300) || null;

  const row = await glashMaybeOne<{ id: string }>(
    `insert into public.deal_proposal_views
       (proposal_id, kind, device_type, os_name, browser_name, bot_name, user_agent, visitor_key, referrer, language)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     returning id::text`,
    [
      input.proposalId, kind, described.device_type, described.os_name, described.browser_name, described.bot,
      userAgent.slice(0, 400), visitorKey, referrer,
      (input.headers.get("accept-language") || "").split(",")[0]?.trim().slice(0, 20) || null,
    ],
  ).catch(() => null);

  return { visitId: row?.id || null, kind, ip };
}

/**
 * Networks that belong to a cloud rather than to a company.
 *
 * An email security scanner opens every link in a message before the person
 * it was sent to ever sees it, and it arrives dressed as a browser: a real
 * Chrome user agent, a plausible screen, no sign of being a bot. The user
 * agent test above cannot see it, so for a while every proposal sent to a
 * large company came back "opened" within a minute and the reading figures
 * were being read as the client's behaviour.
 *
 * What gives it away is the address. Staff at a company reach us from their
 * employer's network or their own ISP; an opening that comes from the
 * operator of a cloud is the cloud. Microsoft is worth stating plainly,
 * because it looks like the risky one and is not: somebody at their desk in
 * an Office organisation is on their employer's network, never on Microsoft
 * Corporation's own, which carries Azure and Defender.
 *
 * It is deliberately not folded into 'preview'. A link unfurling in WhatsApp
 * means the proposal was forwarded, which is worth knowing and is good news.
 * A security scan is neither.
 */
const SCANNER_NETWORK = /(microsoft|amazon|facebook|google|leaseweb|digitalocean|linode|hetzner|ovh|cloudflare|oracle|akamai|fastly|zscaler|proofpoint|mimecast|barracuda|forcepoint|netskope|space exploration)/i;

export function isScannerNetwork(network: string | null | undefined): boolean {
  return Boolean(network && SCANNER_NETWORK.test(network));
}

type VisitLocation = {
  city: string | null; region: string | null; country: string | null;
  country_code: string | null; network: string | null; timezone: string | null;
};

const locationCache = new Map<string, { at: number; value: VisitLocation | null }>();

/** City, region, country and network for an address. Never throws. */
async function lookupLocation(ip: string): Promise<VisitLocation | null> {
  const attempt = async (url: string, read: (json: any) => VisitLocation | null) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2500), headers: { "User-Agent": "cdsspace-proposals/1.0" }, cache: "no-store" });
      if (!response.ok) return null;
      return read(await response.json());
    } catch {
      return null;
    }
  };
  return await attempt(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, (json) => (
    json && !json.error && json.country_name
      ? { city: json.city || null, region: json.region || null, country: json.country_name || null, country_code: json.country_code || null, network: json.org || null, timezone: json.timezone || null }
      : null
  )) || await attempt(`https://ipwho.is/${encodeURIComponent(ip)}`, (json) => (
    json && json.success !== false && json.country
      ? { city: json.city || null, region: json.region || null, country: json.country || null, country_code: json.country_code || null, network: json.connection?.org || json.connection?.isp || null, timezone: json.timezone?.id || null }
      : null
  ));
}

/**
 * Fills in where a visit came from. Run after the response is sent.
 *
 * The table is named by the caller rather than passed through as a parameter,
 * because a table name cannot be bound: only the two literals below reach it,
 * so there is nothing a visitor can steer.
 */
export async function locateVisit(table: "deal_proposal_views" | "invoice_views", visitId: string, ip: string) {
  if (!visitId || isPrivateIp(ip)) return;
  const cached = locationCache.get(ip);
  const value = cached && Date.now() - cached.at < 6 * 60 * 60_000 ? cached.value : await lookupLocation(ip);
  if (!cached) locationCache.set(ip, { at: Date.now(), value });
  if (locationCache.size > 2000) locationCache.clear();
  if (!value) return;
  /**
   * The network is only known here, after the address has been looked up, so
   * this is the first moment a scanner can be recognised. An opening already
   * recorded as the client's is corrected; an internal look or a link preview
   * is left alone, because both were identified by surer means.
   */
  const scanner = isScannerNetwork(value.network);
  await glashQuery(
    `update public.${table === "invoice_views" ? "invoice_views" : "deal_proposal_views"}
        set city = $2, region = $3, country = $4, country_code = $5, network = $6, timezone = coalesce(timezone, $7),
            kind = case when $8::boolean and kind = 'client' then 'scanner' else kind end
      where id = $1::uuid`,
    [visitId, value.city, value.region, value.country, value.country_code, value.network?.slice(0, 120) || null, value.timezone, scanner],
  ).catch(() => undefined);
}

/** The proposal spelling of {@link locateVisit}, kept for its existing callers. */
export async function locateProposalVisit(visitId: string, ip: string) {
  return locateVisit("deal_proposal_views", visitId, ip);
}

/** What the reader's browser reports while they read: time, depth, zone, screen. */
export async function recordProposalEngagement(input: {
  token: string;
  visitId: string;
  seconds: number;
  depth: number;
  timezone?: string;
  language?: string;
  screen?: string;
}) {
  await glashQuery(
    `update public.deal_proposal_views view
        set seconds_active = greatest(view.seconds_active, least($3::int, 4 * 3600)),
            max_depth = greatest(view.max_depth, least(greatest($4::int, 0), 100)),
            last_seen_at = now(),
            -- The reader's own clock beats a guess from their network.
            timezone = coalesce(nullif($5, ''), view.timezone),
            language = coalesce(nullif($6, ''), view.language),
            screen = coalesce(view.screen, nullif($7, ''))
       from public.deal_proposals proposal
      where view.id = $2::uuid and view.proposal_id = proposal.id and proposal.public_token = $1::uuid
        and view.viewed_at > now() - interval '12 hours'`,
    [
      input.token, input.visitId, Math.max(0, Math.round(input.seconds)), Math.round(input.depth),
      String(input.timezone || "").slice(0, 60), String(input.language || "").slice(0, 20), String(input.screen || "").slice(0, 20),
    ],
  ).catch(() => undefined);
}

export async function listProposalVisits(proposalId: string): Promise<ProposalVisit[]> {
  const rows = await glashQuery<any>(
    `select id::text, kind, viewed_at, last_seen_at, seconds_active, max_depth, device_type, os_name, browser_name, bot_name,
            visitor_key, city, region, country, country_code, network, timezone, language, screen, referrer
       from public.deal_proposal_views where proposal_id = $1::uuid
      order by viewed_at desc limit 300`,
    [proposalId],
  );
  return rows.map((row) => ({
    ...row,
    viewed_at: new Date(row.viewed_at).toISOString(),
    last_seen_at: new Date(row.last_seen_at).toISOString(),
    seconds_active: Number(row.seconds_active || 0),
    max_depth: Number(row.max_depth || 0),
  }));
}
