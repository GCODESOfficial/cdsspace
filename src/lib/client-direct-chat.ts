import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { clientCards, type ClientCard } from "@/lib/client-social";

/**
 * Client-to-client conversations. One row per pair of people
 * (client_direct_threads), opened by a request the other person accepts,
 * declines or blocks. Messages only flow once it is accepted.
 */

export type DirectThreadRow = {
  id: string;
  requester_id: string;
  recipient_id: string;
  status: "pending" | "accepted" | "declined" | "blocked";
  blocked_by: string | null;
  intro: string | null;
  created_at: string;
  responded_at: string | null;
  last_message_at: string | null;
  requester_last_read_at: string | null;
  recipient_last_read_at: string | null;
};

/** Someone who declined can be asked again after this long. */
export const REASK_AFTER_DAYS = 30;

export async function threadForPair(a: string, b: string) {
  return glashMaybeOne<DirectThreadRow>(
    `select * from public.client_direct_threads
      where least(requester_id, recipient_id) = least($1::uuid, $2::uuid)
        and greatest(requester_id, recipient_id) = greatest($1::uuid, $2::uuid)`,
    [a, b],
  );
}

/** The thread, only if this client is one of its two people. */
export async function threadForMember(threadId: string, userId: string) {
  return glashMaybeOne<DirectThreadRow>(
    `select * from public.client_direct_threads where id = $1 and (requester_id = $2 or recipient_id = $2)`,
    [threadId, userId],
  );
}

export function otherPerson(thread: DirectThreadRow, userId: string) {
  return thread.requester_id === userId ? thread.recipient_id : thread.requester_id;
}

export type ConversationView = {
  id: string;
  status: DirectThreadRow["status"];
  direction: "incoming" | "outgoing";
  /** True when this client blocked the other person. */
  blockedByMe: boolean;
  other: ClientCard;
  intro: string | null;
  lastMessage: string;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
};

/** Everything a client sees in their people list, newest activity first. */
export async function conversationsFor(userId: string): Promise<ConversationView[]> {
  const rows = await glashQuery<DirectThreadRow & { last_body: string | null; unread: number }>(
    `select t.*,
            (select m.body from public.client_direct_messages m
              where m.thread_id = t.id and m.deleted_at is null
              order by m.created_at desc limit 1) as last_body,
            (select count(*)::int from public.client_direct_messages m
              where m.thread_id = t.id and m.deleted_at is null and m.sender_id <> $1
                and m.created_at > coalesce(case when t.requester_id = $1 then t.requester_last_read_at else t.recipient_last_read_at end, 'epoch'::timestamptz)) as unread
       from public.client_direct_threads t
      where (t.requester_id = $1 or t.recipient_id = $1)
        -- A declined request, or a block placed on this client, is never
        -- shown back to them: it simply goes quiet. Only the person who
        -- blocked sees the block, so they can lift it.
        and t.status <> 'declined'
        and not (t.status = 'blocked' and t.blocked_by is distinct from $1)
      order by coalesce(t.last_message_at, t.responded_at, t.created_at) desc
      limit 200`,
    [userId],
  );
  const cards = await clientCards(rows.map((row) => otherPerson(row, userId)));
  return rows.flatMap((row) => {
    const other = cards.get(otherPerson(row, userId));
    if (!other) return [];
    return [{
      id: row.id,
      status: row.status,
      direction: row.requester_id === userId ? "outgoing" as const : "incoming" as const,
      blockedByMe: row.status === "blocked" && row.blocked_by === userId,
      other,
      intro: row.intro,
      lastMessage: row.last_body || (row.status === "pending" ? (row.intro || "Chat request") : ""),
      lastMessageAt: row.last_message_at || row.created_at,
      unreadCount: Number(row.unread || 0),
      createdAt: row.created_at,
    }];
  });
}
