/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { CHAT_ATTACHMENT_BUCKET } from "@/lib/chat-attachments";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { getChatViewer } from "@/lib/team-chat-auth";
import { validateChatUpload } from "@/lib/chat-upload-limits";
import { canViewTeamThread, isAttachmentRestrictedThread } from "@/lib/team-chat-server";
import { viewerIsSuperAdmin } from "@/lib/team-chat-auth";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const viewer = await getChatViewer();
  const db = getGlashDbAdmin() as any;
  if (!viewer || !db) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get("file") as File;
    if (!file) {
      return NextResponse.json({ ok: false, error: "No file provided" }, { status: 400 });
    }

    // Direct member chats accept photos and voice notes, but documents and videos remain in
    // managed group spaces. Block before upload so no orphaned blob is stored.
    const threadId = String(formData.get("threadId") || "");
    if (threadId) {
      if (!(await canViewTeamThread(viewer, threadId))) {
        return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
      }
      // Admins are exempt. "Keep documents in managed group spaces" is a rule
      // for team members; applying it to the person who manages those spaces
      // meant a super admin could not send a PDF in any of the direct threads
      // that predate the includes_admin flag being set.
      const restricted = !viewerIsSuperAdmin(viewer)
        && await isAttachmentRestrictedThread(threadId);
      if (restricted && !file.type.startsWith("image/") && !file.type.startsWith("audio/")) {
        return NextResponse.json(
          { ok: false, error: "Documents and videos belong in a department or project group chat. Photos and voice notes can be sent directly in this chat." },
          { status: 403 },
        );
      }
    }

    // Authoritative size/type enforcement (images and documents 20-25MB,
    // videos 150MB) - the
    // client checks too, but never trust the client. 413 = Payload Too Large.
    const check = validateChatUpload(file.size, file.type || "", file.name);
    if (!check.ok) {
      return NextResponse.json({ ok: false, error: check.error }, { status: 413 });
    }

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
    const fileName = `${crypto.randomUUID()}.${safe.ext}`;
    const filePath = `chat-attachments/${fileName}`;

    // Private bucket: reachable only through /api/chat/attachments.
    const { data: upload, error: uploadError } = await db.storage
      .from(CHAT_ATTACHMENT_BUCKET)
      .upload(filePath, safe.buffer, {
        contentType: safe.contentType,
        upsert: false,
      });

    if (uploadError) throw uploadError;

    const { data: { publicUrl } } = db.storage
      .from(CHAT_ATTACHMENT_BUCKET)
      .getPublicUrl(filePath);

    return NextResponse.json({ ok: true, publicUrl });
  } catch (err: any) {
    console.error("Upload handler error:", err);
    return NextResponse.json({ ok: false, error: err.message }, { status: err instanceof UploadSecurityError ? err.status : 500 });
  }
}
