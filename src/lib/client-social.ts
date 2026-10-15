import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { deliverClientNotificationById } from "@/lib/notification-delivery";

/**
 * Clients reaching each other: finding a CDS Space account by the email its
 * owner signs in with, and telling them about it. Only verified, active
 * accounts can be found, and a lookup never says more than "no account".
 */

export type ClientCard = {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
};

export function normalizeClientEmail(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

export function isPlausibleEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

export function clientDisplayName(row: { full_name?: string | null; company_name?: string | null; email?: string | null }) {
  return row.full_name?.trim() || row.company_name?.trim() || row.email || "CDS Space member";
}

/** A verified, active CDS Space client account with this email, if there is one. */
export async function findClientByEmail(email: string): Promise<ClientCard | null> {
  const row = await glashMaybeOne<{ id: string; email: string; full_name: string | null; company_name: string | null; avatar_url: string | null }>(
    `select id, email, full_name, company_name, avatar_url
       from public.profiles
      where lower(email) = $1
        and email_verified_at is not null
        and coalesce(account_status, 'active') = 'active'
      limit 1`,
    [normalizeClientEmail(email)],
  );
  return row ? { id: row.id, email: row.email, name: clientDisplayName(row), avatar_url: row.avatar_url } : null;
}

export async function clientCards(ids: string[]): Promise<Map<string, ClientCard>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return new Map();
  const rows = await glashQuery<{ id: string; email: string; full_name: string | null; company_name: string | null; avatar_url: string | null }>(
    `select id, email, full_name, company_name, avatar_url from public.profiles where id = any($1::uuid[])`,
    [unique],
  );
  return new Map(rows.map((row) => [row.id, { id: row.id, email: row.email, name: clientDisplayName(row), avatar_url: row.avatar_url }]));
}

/** A bell notification for a client, sent to their device and inbox straight away. */
export async function notifyClient(input: { userId: string; title: string; message: string; link: string }) {
  try {
    const row = await glashMaybeOne<{ id: string }>(
      `insert into public.notifications (user_id, type, title, message, link, is_read)
       values ($1, 'new_message', $2, $3, $4, false)
       returning id`,
      [input.userId, input.title.slice(0, 160), input.message.slice(0, 300), input.link],
    );
    if (row?.id) void deliverClientNotificationById(row.id);
  } catch (error) {
    console.error("[client-social] notification failed:", error);
  }
}
