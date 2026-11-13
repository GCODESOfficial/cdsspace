import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Proving a Meta webhook delivery actually came from Meta.
 *
 * The Facebook, Instagram and WhatsApp Cloud webhooks all post to public URLs.
 * The only thing that distinguishes a real delivery from one typed by anybody
 * who learned the path is the `X-Hub-Signature-256` header: an HMAC-SHA256 of
 * the exact bytes of the request body, keyed with the app secret.
 *
 * Without that check these endpoints accepted whatever arrived, so a stranger
 * could put messages into the team inbox that appear to come from a customer,
 * and every downstream thing that reacts to a new message would react.
 *
 * Two rules worth stating because they are easy to get wrong:
 *
 *   - The HMAC covers the raw body. Parsing to JSON and re-serialising changes
 *     the bytes (key order, spacing, unicode escapes) and the signature will
 *     not match, so the caller must hand over the text as it arrived.
 *   - A missing secret is not a reason to let a delivery through. If nothing
 *     is configured there is no way to tell a real event from a forged one,
 *     and the safe answer to "I cannot tell" is no.
 */

export type MetaSignatureResult =
  | { ok: true }
  | { ok: false; reason: string; status: number };

const PREFIX = "sha256=";

export function verifyMetaWebhookSignature(input: {
  rawBody: string;
  header: string | null;
  appSecret: string | null | undefined;
  /** Named in the log line so an operator knows which secret to set. */
  label: string;
}): MetaSignatureResult {
  const secret = String(input.appSecret || "").trim();
  if (!secret) {
    return {
      ok: false,
      reason: `${input.label} webhook rejected: no app secret is configured, so a delivery cannot be proved genuine.`,
      status: 503,
    };
  }

  const header = String(input.header || "").trim();
  if (!header.startsWith(PREFIX)) {
    return { ok: false, reason: `${input.label} webhook rejected: no X-Hub-Signature-256 header.`, status: 401 };
  }

  const provided = header.slice(PREFIX.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) {
    return { ok: false, reason: `${input.label} webhook rejected: malformed signature.`, status: 401 };
  }

  const expected = createHmac("sha256", secret).update(input.rawBody, "utf8").digest("hex");
  // Both are 64 hex characters by the checks above, so the lengths always
  // match and timingSafeEqual cannot throw.
  const matches = timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(provided, "hex"));
  if (!matches) {
    return { ok: false, reason: `${input.label} webhook rejected: signature does not match the body.`, status: 401 };
  }

  return { ok: true };
}
