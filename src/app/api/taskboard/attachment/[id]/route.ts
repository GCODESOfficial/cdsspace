import { NextRequest, NextResponse } from "next/server";
import { contentDisposition } from "@/lib/content-disposition";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { downloadTaskAttachment } from "@/lib/taskboard/attachments";
import { getTaskboardViewer, requireTaskAccess } from "@/lib/taskboard/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Only these are ever opened in the browser. Everything else downloads. */
const SAFE_INLINE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"]);

/**
 * A task document, for someone who can see its task. Not found looks the same
 * as not allowed, so the address reveals nothing about what exists.
 *
 * The file came from another person, so it is served to be inert: its type
 * cannot be re-guessed by the browser, and the policy forbids it running
 * anything or reaching the page around it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const notFound = () => NextResponse.json({ error: "Attachment not found." }, { status: 404 });
  if (!UUID.test(id)) return notFound();

  const [team, admin] = await Promise.all([getTaskboardViewer("team"), getTaskboardViewer("admin")]);
  if (!team && !admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const attachment = await glashMaybeOne<{ task_id: string; title: string; storage_path: string | null; mime_type: string | null }>(
    `select task_id, title, storage_path, mime_type from public.task_board_attachments where id = $1 and kind = 'upload'`,
    [id],
  );
  if (!attachment?.storage_path) return notFound();
  const allowed = (team && await requireTaskAccess(team, attachment.task_id)) || (admin && await requireTaskAccess(admin, attachment.task_id));
  if (!allowed) return notFound();

  let file: Buffer;
  try {
    file = await downloadTaskAttachment(attachment.storage_path);
  } catch {
    return NextResponse.json({ error: "This file is no longer available." }, { status: 410 });
  }
  const mime = attachment.mime_type || "application/octet-stream";
  const inline = SAFE_INLINE.has(mime) && req.nextUrl.searchParams.get("download") !== "1";
  return new NextResponse(new Uint8Array(file), {
    headers: {
      "Content-Type": inline ? mime : "application/octet-stream",
      "Content-Length": String(file.length),
      "Content-Disposition": contentDisposition(attachment.title, inline ? "inline" : "attachment"),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": mime === "application/pdf" ? "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" : "default-src 'none'; sandbox",
    },
  });
}
