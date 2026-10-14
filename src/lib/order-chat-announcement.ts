import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

/**
 * Posts a started order into the client's own chat room.
 *
 * An order that is only half filled in is the one most worth a conversation,
 * but a draft lives in a table nobody watches, so it was invisible until the
 * client either finished it or gave up. Dropping one line into their chat puts
 * it in front of the team the moment it starts.
 *
 * Draft routes autosave on every change, so this must announce once per order
 * and never again. The order id is written into the message metadata and is
 * what makes a repeat insert a no-op.
 */

export type StartedOrderKind = "merch" | "banner";

const COPY: Record<StartedOrderKind, { noun: string; where: string }> = {
  merch: { noun: "merch order", where: "the merch studio" },
  banner: { noun: "banner request", where: "the banner studio" },
};

export async function announceOrderStarted(input: {
  kind: StartedOrderKind;
  orderId: string;
  userId: string;
  displayId: string | null;
  title: string | null;
}): Promise<{ posted: boolean }> {
  const copy = COPY[input.kind];
  if (!copy || !input.orderId || !input.userId) return { posted: false };

  const reference = [input.displayId, input.title].filter(Boolean).join(" · ") || copy.noun;
  const message = `A ${copy.noun} was just started in ${copy.where}: ${reference}. It is still a draft, so reply here if anything needs clearing up and we will help finish it.`;

  // One announcement per order. The uniqueness lives in the metadata rather
  // than a new table, so an order started twice in the same second still only
  // reaches the chat once.
  const inserted = await glashMaybeOne<{ id: string }>(
    `insert into public.chat_messages (
       room_id, sender_id, sender_role, message, is_read, source,
       message_type, delivery_status, sent_at, metadata
     )
     select 'client_' || $1::text, null, 'admin', $2, false, 'web',
            'text', 'sent', now(),
            jsonb_build_object(
              'kind', 'order_started',
              'automated', true,
              'order_kind', $3::text,
              'order_id', $4::text,
              'display_id', $5::text
            )
      where not exists (
        select 1 from public.chat_messages existing
         where existing.room_id = 'client_' || $1::text
           and existing.metadata->>'kind' = 'order_started'
           and existing.metadata->>'order_id' = $4::text
      )
     returning id`,
    [input.userId, message, input.kind, input.orderId, input.displayId || ""],
  );

  return { posted: Boolean(inserted?.id) };
}

/**
 * Best-effort announcement: a chat failure must never fail the order itself.
 *
 * The draft routes run this while saving, and a client losing their work
 * because a message could not be posted would be a far worse bug than a
 * missing notification.
 */
export async function announceOrderStartedSafely(input: Parameters<typeof announceOrderStarted>[0]) {
  try {
    return await announceOrderStarted(input);
  } catch (error) {
    console.error("[order-chat] could not announce a started order", error);
    return { posted: false };
  }
}

/**
 * Marks the announcement as handled once the order stops being a draft, so the
 * chat does not keep pointing at something the client already finished.
 */
export async function noteOrderNoLongerDraft(orderId: string) {
  if (!orderId) return;
  await glashQuery(
    `update public.chat_messages
        set metadata = metadata || jsonb_build_object('order_submitted', true)
      where metadata->>'kind' = 'order_started'
        and metadata->>'order_id' = $1::text
        and coalesce(metadata->>'order_submitted', 'false') <> 'true'`,
    [orderId],
  ).catch((error) => console.error("[order-chat] could not mark an order as submitted", error));
}
