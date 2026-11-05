import { NextRequest, NextResponse } from "next/server";
import {
  chatAttachmentPreview,
  chatPreviewVersion,
  downloadChatAttachment,
  findViewableChatAttachment,
  type ChatAttachmentScope,
} from "@/lib/chat-attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One chat attachment, for anyone who can see its conversation, on the web or
 * in the app (bearer token):
 *   ?scope=team|direct   which chat the message lives in (team includes client project chat)
 *   ?preview=1           a small WebP thumbnail of an image or a PDF's first page
 *   ?download=1          the file itself, saved under its real name
 *   (neither)            the file, opened in place where the browser can show it
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ messageId: string }> }) {
  const { messageId } = await params;
  const scope = (req.nextUrl.searchParams.get("scope") === "direct" ? "direct" : "team") as ChatAttachmentScope;
  if (!UUID.test(messageId)) return NextResponse.json({ error: "Attachment not found." }, { status: 404 });

  const attachment = await findViewableChatAttachment(scope, messageId);
  if (!attachment) return NextResponse.json({ error: "Attachment not found." }, { status: 404 });
  // Media relayed from WhatsApp or another inbox is not ours to serve.
  if (!attachment.path) {
    return NextResponse.json({ error: "This attachment is hosted elsewhere.", external_url: attachment.url }, { status: 409 });
  }

  if (req.nextUrl.searchParams.get("preview") === "1") {
    const etag = `"chat-preview-${chatPreviewVersion(attachment.path)}"`;
    if (req.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers: { ETag: etag } });
    try {
      const preview = await chatAttachmentPreview(attachment);
      return new NextResponse(new Uint8Array(preview), {
        headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400", ETag: etag, "X-Content-Type-Options": "nosniff" },
      });
    } catch {
      return NextResponse.json({ error: "No preview is available for this file." }, { status: 415 });
    }
  }

  let file: Buffer;
  try {
    file = await downloadChatAttachment(attachment.path, attachment.bucket);
  } catch {
    return NextResponse.json({ error: "This file is no longer available." }, { status: 410 });
  }
  const forceDownload = req.nextUrl.searchParams.get("download") === "1";
  const inline = !forceDownload && ["image", "pdf", "video", "audio"].includes(attachment.kind);
  const asciiName = attachment.fileName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return new NextResponse(new Uint8Array(file), {
    headers: {
      "Content-Type": attachment.mimeType,
      "Content-Length": String(file.length),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": attachment.kind === "pdf" ? "frame-ancestors 'self'" : "default-src 'none'; sandbox",
    },
  });
}
