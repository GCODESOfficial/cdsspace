import "server-only";

import crypto from "node:crypto";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { clientIp, describeUserAgent, isInternalVisitor } from "@/lib/proposal-views";

/**
 * Who opened an invoice link, on what, from where, and for how long.
 *
 * This is the invoice twin of proposal-views: the same three kinds of opening
 * (the client, one of us signed in, and a link-preview bot), the same hashed
 * visitor key instead of an address, and the same engagement beacon. Keeping
 * the shapes identical is what lets the analytics page read proposals and
 * invoices side by side in one query.
 */

export type InvoiceVisitKind = "client" | "internal" | "preview";

/**
 * Records one opening. Returns the visit id the page hands to its beacon.
 *
 * The invoice is resolved from the public token here rather than by the
 * caller, so an unknown or malformed token simply records nothing.
 */
export async function recordInvoiceVisit(input: {
  token: string;
  headers: Headers;
  cookie: (name: string) => string | undefined;
}) {
  const token = String(input.token || "").slice(0, 120);
  if (!token) return { visitId: null, kind: "client" as InvoiceVisitKind, ip: "" };

  // The public page accepts either the token or the invoice number, so the
  // lookup has to accept both exactly as loadPublicInvoice does.
  const invoice = await glashMaybeOne<{ id: string }>(
    `select id::text from public.finance_invoices
      where public_token = $1 or lower(invoice_number) = lower($1)
      limit 1`,
    [token],
  ).catch(() => null);
  if (!invoice) return { visitId: null, kind: "client" as InvoiceVisitKind, ip: "" };

  const userAgent = input.headers.get("user-agent") || "";
  const described = describeUserAgent(userAgent);
  const internal = !described.bot && (await isInternalVisitor(input.cookie));
  const kind: InvoiceVisitKind = described.bot ? "preview" : internal ? "internal" : "client";
  const ip = clientIp(input.headers);
  const visitorKey = ip || userAgent
    ? crypto.createHash("sha256").update(`${ip}|${userAgent}|${invoice.id}`).digest("hex").slice(0, 24)
    : null;

  const row = await glashMaybeOne<{ id: string }>(
    `insert into public.invoice_views
       (invoice_id, kind, device_type, os_name, browser_name, bot_name, user_agent, visitor_key, referrer, language)
     values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     returning id::text`,
    [
      invoice.id, kind, described.device_type, described.os_name, described.browser_name, described.bot,
      userAgent.slice(0, 400), visitorKey,
      (input.headers.get("referer") || "").slice(0, 300) || null,
      (input.headers.get("accept-language") || "").split(",")[0]?.trim().slice(0, 20) || null,
    ],
  ).catch(() => null);

  return { visitId: row?.id || null, kind, ip };
}

/** What the reader's browser reports while they read: time, depth, zone, screen. */
export async function recordInvoiceEngagement(input: {
  token: string;
  visitId: string;
  seconds: number;
  depth: number;
  timezone?: string;
  language?: string;
  screen?: string;
}) {
  await glashQuery(
    // The join back through the invoice's own token is the authorisation: the
    // beacon can only lengthen a visit that belongs to the link it was served
    // from, and only while that visit is fresh.
    `update public.invoice_views view
        set seconds_active = greatest(view.seconds_active, least($3::int, 4 * 3600)),
            max_depth = greatest(view.max_depth, least(greatest($4::int, 0), 100)),
            last_seen_at = now(),
            timezone = coalesce(nullif($5, ''), view.timezone),
            language = coalesce(nullif($6, ''), view.language),
            screen = coalesce(view.screen, nullif($7, ''))
       from public.finance_invoices invoice
      where view.id = $2::uuid and view.invoice_id = invoice.id
        and (invoice.public_token = $1 or lower(invoice.invoice_number) = lower($1))
        and view.viewed_at > now() - interval '12 hours'`,
    [
      input.token, input.visitId, Math.max(0, Math.round(input.seconds)), Math.round(input.depth),
      String(input.timezone || "").slice(0, 60), String(input.language || "").slice(0, 20), String(input.screen || "").slice(0, 20),
    ],
  ).catch(() => undefined);
}
