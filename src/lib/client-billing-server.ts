import "server-only";

import type { ClientBillingCurrency } from "@/lib/client-billing";
import { normalizeClientBillingCurrency } from "@/lib/client-billing";

interface ProfileCurrencyQuery {
  from: (table: string) => {
    select: (columns: string) => {
      ilike: (column: string, value: string) => {
        limit: (count: number) => {
          maybeSingle: () => Promise<{ data?: { billing_currency?: string | null } | null; error?: unknown }>;
        };
      };
    };
  };
}

/**
 * Registered client accounts own their billing currency. An admin-selected
 * currency remains the fallback for contacts who do not have a client account.
 */
export async function resolveClientBillingCurrency(
  db: ProfileCurrencyQuery,
  email: unknown,
  fallback: string,
): Promise<string> {
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalizedEmail) return fallback;

  const { data, error } = await db
    .from("profiles")
    .select("billing_currency")
    .ilike("email", normalizedEmail)
    .limit(1)
    .maybeSingle();

  if (error) return fallback;
  return normalizeClientBillingCurrency(data?.billing_currency) || fallback;
}

export function clientCurrencyOrDefault(value: unknown): ClientBillingCurrency {
  return normalizeClientBillingCurrency(value) || "USD";
}

/**
 * The currency a document is actually raised in.
 *
 * A client account's own billing currency is the right default, but it must
 * not overrule a currency a person deliberately picked: an invoice saved in
 * dollars was being rewritten to the client's naira default while keeping the
 * dollar figures, so a 12,500 dollar invoice became a 12,500 naira one and
 * undercharged by the exchange rate.
 *
 * So an explicit, valid choice wins. The client's stored currency is consulted
 * only when no choice was made, and the supplied fallback only when neither
 * exists.
 */
export async function resolveDocumentCurrency(
  db: ProfileCurrencyQuery,
  email: unknown,
  chosen: unknown,
  allowed: readonly string[],
  fallback: string,
): Promise<string> {
  const requested = typeof chosen === "string" ? chosen.trim().toUpperCase() : "";
  if (requested && allowed.includes(requested)) return requested;
  return resolveClientBillingCurrency(db, email, fallback);
}
