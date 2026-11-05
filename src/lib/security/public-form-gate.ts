import "server-only";

import { NextResponse } from "next/server";
import { clientRequestContext, consumeSecurityRateLimit } from "@/lib/client-login-security";

/**
 * The gate every public, unauthenticated form endpoint goes through.
 *
 * These endpoints are open by necessity: a visitor requesting a quote has no
 * account. Open does not mean unlimited. Without a brake, one script can empty
 * a mailbox allowance, fill a table, or use an endpoint that mails a branded
 * message as a way to send mail from our domain to anyone it likes.
 *
 * Two checks, both cheap:
 *
 *   - the request came from one of our own pages, by Origin. This is not proof
 *     of anything (a script sets its own headers) but it costs an attacker the
 *     casual path and costs an honest browser nothing.
 *   - how often this network has asked, counted in the shared store, falling
 *     back to this instance's memory when the database is away.
 *
 * It never reports why it refused in a way that helps someone tune a script:
 * the caller gets one sentence and a 429.
 */
export type PublicFormGate =
  | { ok: true; ip: string }
  | { ok: false; response: NextResponse };

export async function publicFormGate(
  req: Request,
  options: { bucket: string; limit?: number; windowSeconds?: number; blockSeconds?: number; requireOrigin?: boolean },
): Promise<PublicFormGate> {
  const requireOrigin = options.requireOrigin !== false;
  if (requireOrigin && !sameSiteRequest(req)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "This form can only be submitted from the CDS Space website." }, { status: 403 }),
    };
  }

  const context = await clientRequestContext();
  const blocked = await consumeSecurityRateLimit({
    bucket: options.bucket,
    identifier: context.ipHash,
    limit: options.limit ?? 8,
    windowSeconds: options.windowSeconds ?? 10 * 60,
    blockSeconds: options.blockSeconds ?? 30 * 60,
  });
  if (blocked) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Too many submissions from this connection. Please try again later." }, { status: 429 }),
    };
  }

  return { ok: true, ip: context.ip };
}

/** True when the browser says the request came from one of our own pages. */
export function sameSiteRequest(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!host) return false;
  // A form posted by a page in the same site sends Origin. Some privacy modes
  // strip it on same-origin requests, in which case Referer still carries the
  // page it came from.
  const candidate = origin || req.headers.get("referer");
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    if (parsed.host !== host) return false;
    return parsed.protocol === "https:" || parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}
