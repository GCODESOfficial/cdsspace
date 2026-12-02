import { NextRequest, NextResponse } from "next/server";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { TASK_ATTACHMENT_BUCKET, removeTaskAttachmentFile, taskAttachmentUrl } from "@/lib/taskboard/attachments";
import {
  canEditBoard,
  getTaskboardViewer,
  logTaskboardActivity,
  requireTaskAccess,
  type TaskboardPortal,
} from "@/lib/taskboard/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** What a multipart request around one file can reasonably add. */
const MAX_REQUEST_BYTES = MAX_FILE_BYTES + 1024 * 1024;
/** Enough for several large batches in a row, not for filling storage. */
const UPLOADS_PER_WINDOW = 150;
const UPLOAD_WINDOW_MS = 10 * 60_000;
const MAX_ATTACHMENTS_PER_TASK = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanFileName(value: string) {
  return value.replace(/[^a-z0-9._-]/gi, "-").replace(/\.{2,}/g, "-").replace(/-+/g, "-").replace(/^[-.]+/, "").slice(-120) || "attachment";
}

/** The name people see: the file's own name, never a path someone typed around it. */
function displayName(value: string) {
  return (value.split(/[\\/]/).pop() || "attachment").slice(0, 180);
}

/**
 * One task document. A bulk selection is many calls to this, so every file
 * passes every check on its own.
 *
 * What stands between an upload and the rest of the system:
 *  - The request is checked before the body is read: its origin, its size, and
 *    who is asking. An anonymous caller cannot make the server hold a large
 *    upload in memory.
 *  - The caller must be able to edit the board the task is on.
 *  - The file's real type is read from its bytes, never its name or the
 *    browser's claim. Executables, scripts, web pages and PHP are refused, and
 *    images are rebuilt from their pixels.
 *  - The stored path is generated here: nothing the caller sends can steer
 *    where it lands, and it is never written to the app's own disk or run.
 *  - It lands in a private bucket under a random address that is never sent to
 *    a browser, and is only ever read back through a route that checks the
 *    reader can see the task. The address has to stay secret: the storage
 *    platform currently serves private-bucket objects to anyone who has it.
 */
export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  }
  const declaredSize = Number(req.headers.get("content-length") || 0);
  if (declaredSize > MAX_REQUEST_BYTES) {
    return NextResponse.json({ ok: false, error: "Attachments must be 20MB or smaller." }, { status: 413 });
  }

  const portal: TaskboardPortal = req.nextUrl.searchParams.get("portal") === "admin" ? "admin" : "team";
  const viewer = await getTaskboardViewer(portal);
  if (!viewer) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  if (!checkIntelligenceRateLimit(`task-upload:${viewer.kind}:${viewer.id}`, UPLOADS_PER_WINDOW, UPLOAD_WINDOW_MS).allowed) {
    return NextResponse.json({ ok: false, error: "Too many uploads. Wait a few minutes and try again." }, { status: 429 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ ok: false, error: "Upload could not be read." }, { status: 400 });

  const taskId = String(form.get("task_id") || "");
  const file = form.get("file");
  if (!UUID.test(taskId) || !(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "Task and file are required." }, { status: 400 });
  }
  if (file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ ok: false, error: "Attachments must be 20MB or smaller." }, { status: 413 });
  }

  const task = await requireTaskAccess(viewer, taskId);
  if (!task || !(await canEditBoard(viewer, task.board_id))) {
    return NextResponse.json({ ok: false, error: "Task not found or access denied." }, { status: 403 });
  }
  const existing = await glashMaybeOne<{ total: number }>(
    `select count(*)::int as total from public.task_board_attachments where task_id = $1`,
    [task.id],
  );
  if (Number(existing?.total || 0) >= MAX_ATTACHMENTS_PER_TASK) {
    return NextResponse.json({ ok: false, error: `A task can hold ${MAX_ATTACHMENTS_PER_TASK} attachments.` }, { status: 409 });
  }

  let storagePath: string | null = null;
  try {
    const db = getGlashDbAdmin() as any;
    const safe = await assertSafeUpload(file, { allow: ["image", "pdf", "office", "zip", "design"], maxBytes: MAX_FILE_BYTES });
    const safeName = cleanFileName(displayName(file.name).replace(/\.[^.]+$/, ""));
    const attachmentId = crypto.randomUUID();
    storagePath = `private/${task.board_id}/${task.id}/${attachmentId}-${safeName}.${safe.ext}`;
    const { error } = await db.storage
      .from(TASK_ATTACHMENT_BUCKET)
      .upload(storagePath, safe.buffer, { contentType: safe.contentType, upsert: false });
    if (error) throw new Error(error.message);

    const attachment = await glashMaybeOne(
      `insert into public.task_board_attachments
        (id, task_id, kind, title, url, storage_path, mime_type, size_bytes, created_by_kind, created_by_id)
       values ($1,$2,'upload',$3,$4,$5,$6,$7,$8,$9)
       returning *`,
      [
        attachmentId,
        task.id,
        displayName(file.name),
        taskAttachmentUrl(attachmentId),
        storagePath,
        safe.contentType,
        safe.buffer.length,
        viewer.kind,
        viewer.id,
      ],
    );
    await logTaskboardActivity(viewer, {
      boardId: task.board_id,
      taskId: task.id,
      eventType: "attachment_uploaded",
      detail: `Uploaded ${displayName(file.name)}`,
    });
    return NextResponse.json({ ok: true, attachment });
  } catch (error) {
    if (storagePath) await removeTaskAttachmentFile(storagePath).catch(() => undefined);
    // The security gate's refusals are written for the sender. Anything else is
    // internal, so it is logged here and not handed back to the caller.
    if (error instanceof UploadSecurityError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error("[taskboard upload]", error instanceof Error ? error.message : error);
    return NextResponse.json({ ok: false, error: "Upload failed. Try again." }, { status: 500 });
  }
}
