import { NextRequest, NextResponse } from "next/server";
import { absolutePublicUrl } from "@/lib/public-site";
import { chatAttachmentLinks, findViewableChatAttachment, type ChatAttachmentScope } from "@/lib/chat-attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * For the mobile app: what an attachment is and where to fetch it. The
 * preview and download links accept the same bearer token as this request.
 *
 * GET /api/mobile/v1/chat/attachments/{messageId}?scope=team|direct
 * -> { attachment: { message_id, scope, file_name, mime_type, kind, size_bytes,
 *      has_preview, preview_url, download_url, open_url, external_url } }
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ messageId: string }> }) {
  const { messageId } = await params;
  const scope = (req.nextUrl.searchParams.get("scope") === "direct" ? "direct" : "team") as ChatAttachmentScope;
  if (!UUID.test(messageId)) return NextResponse.json({ ok: false, error: "Attachment not found." }, { status: 404 });
  const attachment = await findViewableChatAttachment(scope, messageId);
  if (!attachment) return NextResponse.json({ ok: false, error: "Attachment not found." }, { status: 404 });
  const links = chatAttachmentLinks(scope, messageId);
  const hosted = Boolean(attachment.path);
  return NextResponse.json({
    ok: true,
    attachment: {
      message_id: attachment.messageId,
      scope,
      file_name: attachment.fileName,
      mime_type: attachment.mimeType,
      kind: attachment.kind,
      size_bytes: attachment.sizeBytes,
      has_preview: hosted && (attachment.kind === "image" || attachment.kind === "pdf"),
      preview_url: hosted && (attachment.kind === "image" || attachment.kind === "pdf") ? absolutePublicUrl(links.preview) : null,
      download_url: hosted ? absolutePublicUrl(links.download) : null,
      open_url: hosted ? absolutePublicUrl(links.open) : attachment.url,
      external_url: hosted ? null : attachment.url,
    },
  });
}
