/**
 * The list of people who have asked us to stop sending marketing email.
 *
 * A row here is a standing instruction, not a preference we weigh up. It does
 * not touch transactional mail: an invoice, a password reset or a one-time
 * code is sent because the recipient did something that asks for it, and
 * suppressing those would break the product rather than respect a wish.
 *
 * The link that gets someone here lives in email-unsubscribe-link.ts, which
 * needs no database and is re-exported below so callers have one import.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

import { normalizeEmail } from "@/lib/email-unsubscribe-link";

export * from "@/lib/email-unsubscribe-link";

/** Whether this address has asked us to stop. */
export async function isUnsubscribed(email: string, scope = "marketing"): Promise<boolean> {
  const address = normalizeEmail(email);
  if (!address) return false;
  try {
    const row = await glashMaybeOne<{ id: string }>(
      `select id from public.email_unsubscribes
        where lower(trim(email)) = $1 and scope = $2 and resubscribed_at is null
        limit 1`,
      [address, scope],
    );
    return Boolean(row);
  } catch (error) {
    // A lookup that cannot run must not silently turn into "keep sending".
    console.error("[unsubscribe] could not check the suppression list:", error instanceof Error ? error.message : error);
    throw error;
  }
}

export async function recordUnsubscribe(input: {
  email: string;
  reason?: string;
  source?: string;
  scope?: string;
}): Promise<void> {
  const address = normalizeEmail(input.email);
  if (!address) return;
  await glashQuery(
    `insert into public.email_unsubscribes (email, scope, reason, source)
     values ($1, $2, $3, $4)
     on conflict (lower(trim(email)), scope)
     do update set resubscribed_at = null, reason = excluded.reason, source = excluded.source, created_at = now()`,
    [address, input.scope || "marketing", input.reason?.slice(0, 500) || null, input.source?.slice(0, 120) || null],
  );
}

export async function recordResubscribe(email: string, scope = "marketing"): Promise<void> {
  const address = normalizeEmail(email);
  if (!address) return;
  await glashQuery(
    `update public.email_unsubscribes set resubscribed_at = now()
      where lower(trim(email)) = $1 and scope = $2 and resubscribed_at is null`,
    [address, scope],
  );
}
