import { getGlashDbAdmin } from "@/lib/glashdb";
import { glashMaybeOne } from "@/lib/glashdb/postgres";

/** Private. Only /api/taskboard/attachment/[id] reads from it. */
export const TASK_ATTACHMENT_BUCKET = "task-attachments";
/** Where a file lived before task documents went private. */
const LEGACY_BUCKET = "media";

export const taskAttachmentUrl = (id: string) => `/api/taskboard/attachment/${id}`;

function bucketFor(storagePath: string) {
  return storagePath.startsWith("private/") ? TASK_ATTACHMENT_BUCKET : LEGACY_BUCKET;
}

export async function downloadTaskAttachment(storagePath: string) {
  const { data, error } = await (getGlashDbAdmin() as any).storage.from(bucketFor(storagePath)).download(storagePath);
  if (error || !data) throw new Error("This file is no longer available.");
  return Buffer.from(await data.arrayBuffer());
}

/** Deletes the stored file once no attachment points at it. A duplicated task shares its files. */
export async function removeTaskAttachmentFile(storagePath: string | null | undefined) {
  if (!storagePath?.startsWith("private/")) return;
  const stillUsed = await glashMaybeOne<{ found: number }>(
    `select 1 as found from public.task_board_attachments where storage_path = $1 limit 1`,
    [storagePath],
  );
  if (stillUsed) return;
  // The record is already gone, so nothing links to the file any more. Said out
  // loud when it fails, because the platform's delete does currently fail.
  const { error } = await (getGlashDbAdmin() as any).storage.from(TASK_ATTACHMENT_BUCKET).remove([storagePath]);
  if (error) console.warn(`[taskboard] stored file was not deleted: ${error.message}`);
}
