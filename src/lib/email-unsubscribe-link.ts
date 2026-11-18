/**
 * The unsubscribe link, its signature, and the footer that carries it.
 *
 * Kept apart from the suppression list itself so that building a link needs
 * nothing but a secret: the email templates and the tests can use it without
 * a database, and a missing connection can never be the reason a message goes
 * out with no way to stop it.
 *
 * The link carries a signature of the address rather than a stored token, so
 * it works for an address we have never mailed before and there is no table of
 * live tokens to leak. The signature is checked in constant time, and it only
 * ever authorises removing that one address from marketing mail: the worst a
 * forged link can do is stop mail the forger could not read anyway.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");

/**
 * Any long-lived server secret will do, because this signs a link that only
 * unsubscribes an address. It is deliberately not the session secret.
 */
const SECRET = process.env.EMAIL_UNSUBSCRIBE_SECRET
  || process.env.STAFF_PASSWORD_RESET_SECRET
  || process.env.TEAM_EMAIL_OTP_SECRET
  || "";

/** Where someone can always reach us, when no secret is configured to sign a link. */
const SUPPORT_MAILBOX = "support@cdsspace.pro";

export type EmailKind = "marketing" | "transactional";

export function normalizeEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

export function unsubscribeToken(email: string): string {
  if (!SECRET) return "";
  return createHmac("sha256", SECRET).update(`unsubscribe:${normalizeEmail(email)}`).digest("hex").slice(0, 32);
}

export function verifyUnsubscribeToken(email: string, token: unknown): boolean {
  const expected = unsubscribeToken(email);
  const given = String(token ?? "");
  if (!expected || expected.length !== given.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
  } catch {
    return false;
  }
}

/**
 * The link that ends it. Without a configured secret there is nothing to sign,
 * so the message points at a mailbox a person reads instead of carrying a link
 * that cannot work: a broken unsubscribe is worse than none.
 */
export function unsubscribeUrl(email: string): string {
  const address = normalizeEmail(email);
  const token = unsubscribeToken(address);
  if (!token) return `mailto:${SUPPORT_MAILBOX}?subject=${encodeURIComponent("Unsubscribe")}`;
  return `${SITE_URL}/api/unsubscribe?email=${encodeURIComponent(address)}&token=${token}`;
}

/** The line at the foot of a marketing email. */
export function unsubscribeFooterHtml(email: string): string {
  const url = unsubscribeUrl(email);
  return `<div style="margin-top:10px;font-size:12px;color:#9fb0d6;line-height:1.6;">`
    + `You received this because we work with brands in your field. `
    + `<a href="${url}" style="color:#8ab0ff;text-decoration:underline;">Unsubscribe</a>`
    + ` and we will not email you again.</div>`;
}

export function unsubscribeFooterText(email: string): string {
  return `\n\nTo stop receiving these emails, open ${unsubscribeUrl(email)}`;
}

/** The headers that let an inbox show its own unsubscribe button. */
export function unsubscribeHeaders(email: string): Record<string, string> {
  const url = unsubscribeUrl(email);
  if (url.startsWith("mailto:")) return { "List-Unsubscribe": `<${url}>` };
  return {
    "List-Unsubscribe": `<${url}>, <mailto:${SUPPORT_MAILBOX}?subject=Unsubscribe>`,
    // RFC 8058: the inbox may unsubscribe with a single POST and no page.
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
