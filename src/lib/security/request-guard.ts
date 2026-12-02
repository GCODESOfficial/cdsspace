import { NextResponse, type NextRequest } from "next/server";
import { parseMobileBearer } from "@/lib/client-mobile-session-core.mjs";
import { parseTeamBearer } from "@/lib/team-mobile-session-core.mjs";
import { parseAdminBearer } from "@/lib/admin-mobile-session-core.mjs";
import {
  applicationRateProfile,
  clientNetworkFromHeaders,
  rateLimitBuckets,
  RATE_LIMIT_SESSION_COOKIES,
  mutationBodyLimit,
} from "@/lib/security/request-guard-core.mjs";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const SERVER_TO_SERVER_PATHS = [
  "/api/webhooks/",
  "/api/client/payments/paystack/webhook",
  "/api/cron/",
];

type RequestBucket = {
  tokens: number;
  lastRefill: number;
  lastSeen: number;
};

declare global {
  var cdsRequestBuckets: Map<string, RequestBucket> | undefined;
}

const requestBuckets = globalThis.cdsRequestBuckets ?? new Map<string, RequestBucket>();
globalThis.cdsRequestBuckets = requestBuckets;
const MAX_REQUEST_BUCKETS = 20_000;

function requestFingerprint(value: string) {
  // A small, non-cryptographic hash is sufficient here: this map is ephemeral,
  // never logged, and only keeps raw network addresses and session tokens out
  // of memory keys.
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function pruneRequestBuckets(now: number) {
  if (requestBuckets.size < MAX_REQUEST_BUCKETS) return;
  for (const [key, bucket] of requestBuckets) {
    if (now - bucket.lastSeen > 15 * 60_000) requestBuckets.delete(key);
  }
  if (requestBuckets.size < MAX_REQUEST_BUCKETS) return;
  let removed = 0;
  for (const key of requestBuckets.keys()) {
    requestBuckets.delete(key);
    removed += 1;
    if (removed >= 1_000) break;
  }
}

function exceedsApplicationRate(request: NextRequest) {
  if (isServerToServerPath(request.nextUrl.pathname)) return false;
  const now = Date.now();
  const profile = applicationRateProfile(request.nextUrl.pathname, request.method);
  if (!profile) return false;
  pruneRequestBuckets(now);
  // The mobile app has no cookies: its Bearer token identifies the person, so
  // phones sharing one carrier address aren't limited as a single client.
  // Only the token's shape is checked here; each route verifies the session.
  const sessionToken = RATE_LIMIT_SESSION_COOKIES
    .map((name) => request.cookies.get(name)?.value)
    .find((value) => Boolean(value))
    || parseMobileBearer(request.headers.get("authorization"))
    || parseTeamBearer(request.headers.get("authorization"))
    || parseAdminBearer(request.headers.get("authorization"))
    || undefined;
  const buckets = rateLimitBuckets(profile, clientNetworkFromHeaders(request.headers), sessionToken).map((limit) => {
    const key = requestFingerprint(limit.key);
    const current = requestBuckets.get(key) || { tokens: limit.capacity, lastRefill: now, lastSeen: now };
    const elapsedSeconds = Math.max(0, (now - current.lastRefill) / 1_000);
    current.tokens = Math.min(limit.capacity, current.tokens + elapsedSeconds * limit.refillPerSecond);
    current.lastRefill = now;
    current.lastSeen = now;
    requestBuckets.set(key, current);
    return current;
  });
  // A request spends a token only when every bucket it belongs to has one.
  const allowed = buckets.every((bucket) => bucket.tokens >= 1);
  if (allowed) for (const bucket of buckets) bucket.tokens -= 1;
  return !allowed;
}

function effectiveOrigin(request: NextRequest) {
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host") || request.nextUrl.host;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const protocol = forwardedProto || request.nextUrl.protocol.replace(":", "") || "https";
  return `${protocol}://${host}`;
}

function requestHost(request: NextRequest) {
  return (request.headers.get("x-forwarded-host") || request.headers.get("host") || request.nextUrl.host)
    .split(",")[0]
    .trim()
    .toLowerCase();
}

function productionAllowedHosts() {
  // Keep the platform hostname available for Glash's deployment health check.
  // This is the canonical hostname for the linked `cdsspace` project, not a
  // wildcard, so arbitrary Glash tenants remain blocked.
  // cdsspace.com and its www form are ours but are not canonical. They are
  // admitted only so the request reaches Next and the redirect in
  // next.config.ts can send it to cdsspace.pro. Rejecting them here produced a
  // bodyless 421 on every .com URL, which browsers render as "this page
  // couldn't load" and which no redirect could ever undo.
  const allowed = new Set([
    "cdsspace.pro",
    "www.cdsspace.pro",
    "cdsspace.com",
    "www.cdsspace.com",
    "cdsspace.glashdb.com",
  ]);
  for (const value of [process.env.NEXT_PUBLIC_SITE_URL, process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (!value) continue;
    try {
      allowed.add(new URL(value.includes("://") ? value : `https://${value}`).host.toLowerCase());
    } catch {
      // Ignore malformed optional deployment metadata.
    }
  }
  return allowed;
}

function isInternalHost(host: string) {
  // Glash starts the container and probes it directly on the pod network
  // before any domain is attached, so the Host header is an address such as
  // "localhost:3000" or "172.30.0.3:3000". Those requests can only originate
  // inside the deployment network, and rejecting them made the runtime probe
  // read the app as unhealthy and fail the deployment.
  const hostname = host.replace(/:\d+$/u, "").replace(/^\[|\]$/gu, "");
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/u.test(part))) return false;
  const [first, second] = parts.map(Number);
  if (parts.some((part) => Number(part) > 255)) return false;
  return first === 10
    || first === 127
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

function productionHostAllowed(request: NextRequest) {
  if (process.env.NODE_ENV !== "production") return true;
  const host = requestHost(request);
  return productionAllowedHosts().has(host) || isInternalHost(host);
}

function mutationOriginAllowed(request: NextRequest, origin: string) {
  const parsed = new URL(origin);
  if (process.env.NODE_ENV !== "production") {
    return parsed.origin === new URL(effectiveOrigin(request)).origin;
  }

  // A locally-run production build is the closest browser regression test for
  // camera, microphone and WebRTC behavior. Keep the same-origin requirement,
  // but permit HTTP only when both sides are the exact loopback/private host;
  // public production hosts continue to require HTTPS below.
  const host = requestHost(request);
  if (isInternalHost(host)) {
    return parsed.origin === new URL(effectiveOrigin(request)).origin;
  }

  // Glash terminates HTTPS at its edge and may forward the application request
  // internally over HTTP. Compare the externally visible hosts instead of the
  // proxy transport scheme, while still requiring an HTTPS origin and the exact
  // host used for this request. This keeps cross-site mutations blocked without
  // rejecting legitimate form/API calls made through the edge proxy.
  const originHost = parsed.host.toLowerCase();
  return parsed.protocol === "https:"
    && productionAllowedHosts().has(originHost)
    && originHost === requestHost(request);
}

function isServerToServerPath(pathname: string) {
  return SERVER_TO_SERVER_PATHS.some((path) => pathname === path || pathname.startsWith(path));
}

/**
 * The 429, in the shape the caller can actually read.
 *
 * A browser asking for a page gets a page. Returning a JSON body for an HTML
 * navigation shows the visitor a wall of braces and looks like the site is
 * broken, which was one of the reasons page reads went unmetered for so long.
 * Everything else, including RSC payloads and the mobile app, gets JSON.
 */
function tooManyRequests(request: NextRequest): NextResponse {
  const headers = {
    "Cache-Control": "no-store",
    "Retry-After": "60",
  };
  const accept = request.headers.get("accept") || "";
  const wantsPage = request.method.toUpperCase() === "GET"
    && accept.includes("text/html")
    && !request.nextUrl.pathname.startsWith("/api/")
    // An RSC navigation sets this and expects a payload, not a document.
    && !request.headers.get("rsc");

  if (!wantsPage) {
    return NextResponse.json({ ok: false, error: "Too many requests. Try again shortly." }, { status: 429, headers });
  }

  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>One moment</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
         font: 400 16px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
         background: #f7f8fa; color: #16181d; }
  main { max-width: 26rem; text-align: center; }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 .5rem; letter-spacing: normal; }
  p { margin: 0 0 1.25rem; color: #4a5160; }
  a { display: inline-block; padding: .65rem 1.1rem; border-radius: .5rem; background: #0A4FE8;
      color: #fff; text-decoration: none; font-weight: 500; }
  @media (prefers-color-scheme: dark) {
    body { background: #0e1014; color: #eef0f4; }
    p { color: #a2aab9; }
  }
</style>
</head>
<body>
<main>
<h1>One moment</h1>
<p>We are receiving a lot of requests from your connection. Please wait about a minute and try again.</p>
<a href="${escapeAttribute(request.nextUrl.pathname)}">Try again</a>
</main>
</body>
</html>`;

  return new NextResponse(body, {
    status: 429,
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
}

/** The path is ours, not the caller's, but it is still reflected: escape it. */
function escapeAttribute(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[character] as string));
}

export function guardIncomingRequest(request: NextRequest): NextResponse | null {
  if (!productionHostAllowed(request)) {
    return NextResponse.json({ ok: false, error: "Unrecognized request host." }, { status: 421 });
  }

  if (exceedsApplicationRate(request)) {
    return tooManyRequests(request);
  }

  const contentLength = Number(request.headers.get("content-length") || 0);
  const contentType = request.headers.get("content-type") || "";
  const isMutation = UNSAFE_METHODS.has(request.method.toUpperCase());
  const isAuthSurface = ["/login", "/signup", "/forgot-password", "/reset-password"].includes(request.nextUrl.pathname);
  if (isMutation && Number.isFinite(contentLength)) {
    const limit = mutationBodyLimit(request.nextUrl.pathname, contentType, isAuthSurface);
    if (limit != null && contentLength > limit) {
      return NextResponse.json({ ok: false, error: "Request body is too large." }, { status: 413 });
    }
  }

  if (!isMutation || isServerToServerPath(request.nextUrl.pathname)) return null;

  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite === "cross-site") {
    return NextResponse.json({ ok: false, error: "Cross-site mutation blocked." }, { status: 403 });
  }

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (!mutationOriginAllowed(request, origin)) {
        return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
      }
    } catch {
      return NextResponse.json({ ok: false, error: "Invalid request origin." }, { status: 403 });
    }
  }

  return null;
}
