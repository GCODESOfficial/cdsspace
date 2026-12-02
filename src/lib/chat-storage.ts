/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { getGlashDbAdmin } from "@/lib/glashdb";
import { chatAttachmentLocation } from "@/lib/chat-attachments";

/**
 * Permanently remove a CDS chat attachment without accepting arbitrary paths.
 *
 * The location is resolved the same way the reader resolves it, so a file in
 * the private bucket and an older one in `media` are both deleted from where
 * they actually are rather than from where they used to be kept.
 */
export async function purgeChatAttachment(publicUrl: string | null | undefined) {
  const located = chatAttachmentLocation(publicUrl);
  if (!located) return;
  const db = getGlashDbAdmin() as any;
  if (db?.storage) await db.storage.from(located.bucket).remove([located.path]);
}
