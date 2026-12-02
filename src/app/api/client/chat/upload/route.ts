 
import { NextResponse } from "next/server";
import { getClientChatContext, getClientProjectThread } from "@/lib/client-project-chat";
import { validateChatUpload } from "@/lib/chat-upload-limits";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";
import { CHAT_ATTACHMENT_BUCKET } from "@/lib/chat-attachments";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const context = await getClientChatContext();
  if (!context) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const threadId = String(formData.get("threadId") || "");
    if (!file) return NextResponse.json({ ok: false, error: "No file provided" }, { status: 400 });

    if (threadId) {
      const access = await getClientProjectThread(context.db, context.account.user.id, threadId);
      if (!access) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
      if (access.thread.is_announcement_only) {
        return NextResponse.json({ ok: false, error: "This project channel is read-only." }, { status: 403 });
      }
    }

    const check = validateChatUpload(file.size, file.type || "", file.name);
    if (!check.ok) return NextResponse.json({ ok: false, error: check.error }, { status: 413 });

    // Voice notes are verified by container signature like every other upload.
    const safe = await assertSafeUpload(file, {
      allow: ["image", "pdf", "office", "zip", "design", "audio", "video"],
      maxBytes: Math.max(50 * 1024 * 1024, check.maxBytes),
    });
    if ((check.kind === "image" && safe.kind !== "image")
      || (check.kind === "video" && !safe.contentType.startsWith("video/"))
      || (check.kind === "audio" && !safe.contentType.startsWith("audio/"))
      || (check.kind === "other" && (safe.kind === "image" || safe.contentType.startsWith("video/")))) {
      throw new UploadSecurityError("The file contents do not match the selected attachment type.");
    }
    const path = `chat-attachments/client-${context.account.user.id}/${crypto.randomUUID()}.${safe.ext}`;

    // Private bucket: the only way back to this file is
    // /api/chat/attachments, which checks the reader can see the thread.
    const { error } = await context.db.storage.from(CHAT_ATTACHMENT_BUCKET).upload(path, safe.buffer, {
      contentType: safe.contentType,
      upsert: false,
    });
    if (error) throw error;

    const { data } = context.db.storage.from(CHAT_ATTACHMENT_BUCKET).getPublicUrl(path);
    return NextResponse.json({
      ok: true,
      publicUrl: data.publicUrl,
      fileName: file.name,
      fileSizeBytes: safe.buffer.length,
      mimeType: safe.contentType,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    return NextResponse.json({ ok: false, error: message }, { status: error instanceof UploadSecurityError ? error.status : 500 });
  }
}
