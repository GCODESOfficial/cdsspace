/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { createHash } from "node:crypto";
import sharp from "sharp";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { getChatViewer } from "@/lib/team-chat-auth";
import { canViewTeamThread } from "@/lib/team-chat-server";
import { getClientChatContext, getClientProjectThread } from "@/lib/client-project-chat";
import { getClientChatAdminActor } from "@/lib/client-chat-admin";
import { verifyUser } from "@/lib/admin-auth";

/**
 * Chat attachments, served the same way to the web and the mobile app: a
 * thumbnail for images and PDFs, and the file itself with its real name for
 * download. Each request is checked against the chat the message belongs to,
 * so a link only works for people who can see that conversation.
 *
 * Two message stores carry attachments: team and client-project chat in
 * team_chat_messages ("team" scope), and admin-to-client chat in
 * chat_messages ("direct" scope).
 */

export type ChatAttachmentScope = "team" | "direct";
export type ChatAttachmentKind = "image" | "pdf" | "video" | "audio" | "file";

const MEDIA_MARKER = "/storage/v1/object/public/media/";
const BUCKET = "media";

/** The storage path behind a CDS chat attachment URL, or null for anything else. */
export function chatAttachmentPath(publicUrl: string | null | undefined) {
  if (!publicUrl) return null;
  let pathname = "";
  try { pathname = new URL(publicUrl).pathname; } catch { return null; }
  const index = pathname.indexOf(MEDIA_MARKER);
  if (index < 0) return null;
  const path = decodeURIComponent(pathname.slice(index + MEDIA_MARKER.length));
  if (!path.startsWith("chat-attachments/") || path.includes("..")) return null;
  return path;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic", avif: "image/avif",
  pdf: "application/pdf",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", aac: "audio/aac",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip", txt: "text/plain", csv: "text/csv",
};

/** The stored type when there is one, otherwise read from the file extension. */
export function effectiveMimeType(mimeType: string | null | undefined, nameOrUrl: string) {
  if (mimeType && mimeType !== "application/octet-stream") return mimeType;
  const extension = nameOrUrl.split(/[?#]/)[0].split(".").pop()?.toLowerCase() || "";
  return MIME_BY_EXTENSION[extension] || "application/octet-stream";
}

export function attachmentKind(mimeType: string): ChatAttachmentKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return "file";
}

export type ChatAttachment = {
  messageId: string;
  scope: ChatAttachmentScope;
  url: string;
  path: string | null;
  fileName: string;
  mimeType: string;
  kind: ChatAttachmentKind;
  sizeBytes: number | null;
};

/** "📎 report.pdf" in a direct message body is the only record of its name. */
function nameFromBody(body: string | null | undefined) {
  const match = String(body || "").match(/(?:\u{1F4CE}\s*)([^\n]+?\.[A-Za-z0-9]{2,5})\s*$/u);
  return match?.[1]?.trim() || null;
}

/**
 * The attachment on one message, if the person asking can see that message.
 * Works with cookies on the web and with the app's bearer token, because the
 * session helpers it relies on accept both.
 */
export async function findViewableChatAttachment(scope: ChatAttachmentScope, messageId: string): Promise<ChatAttachment | null> {
  if (scope === "team") {
    const message = await glashMaybeOne<any>(
      `select id, thread_id, attachment_url, file_name, mime_type, file_size_bytes, body, deleted_at
         from public.team_chat_messages where id = $1`,
      [messageId],
    );
    if (!message?.attachment_url || message.deleted_at) return null;
    let allowed = false;
    const viewer = await getChatViewer().catch(() => null);
    if (viewer) allowed = await canViewTeamThread(viewer, message.thread_id).catch(() => false);
    if (!allowed) {
      // A client sees attachments in the project chats they take part in.
      const client = await getClientChatContext().catch(() => null);
      if (client) allowed = Boolean(await getClientProjectThread(client.db, client.account.user.id, message.thread_id).catch(() => null));
    }
    if (!allowed) return null;
    return describe(scope, message.id, message.attachment_url, message.file_name, message.mime_type, message.file_size_bytes, message.body);
  }

  const message = await glashMaybeOne<any>(
    `select id, room_id, file_url, file_name, mime_type, file_size_bytes, message, deleted_at
       from public.chat_messages where id = $1`,
    [messageId],
  ).catch(() => null);
  if (!message?.file_url || message.deleted_at) return null;
  let allowed = Boolean(await getClientChatAdminActor("messages.view").catch(() => null));
  if (!allowed) {
    const user = await verifyUser().catch(() => null) as any;
    allowed = Boolean(user?.user?.id && message.room_id === `client_${user.user.id}`);
  }
  if (!allowed) return null;
  return describe(scope, message.id, message.file_url, message.file_name, message.mime_type, message.file_size_bytes, message.message);
}

function describe(scope: ChatAttachmentScope, id: string, url: string, fileName: string | null, mimeType: string | null, size: number | null, body: string | null): ChatAttachment {
  const path = chatAttachmentPath(url);
  const name = (fileName || nameFromBody(body) || (path || url).split("/").pop()?.split("?")[0] || "attachment").slice(0, 200);
  const mime = effectiveMimeType(mimeType, fileName || name || url);
  return { messageId: id, scope, url, path, fileName: name, mimeType: mime, kind: attachmentKind(mime), sizeBytes: size ? Number(size) : null };
}

export async function downloadChatAttachment(path: string) {
  const db = getGlashDbAdmin() as any;
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (error || !data) throw new Error("The file is no longer available.");
  return Buffer.from(await data.arrayBuffer());
}

// Thumbnails are made once and kept: in memory for a while, and in storage.
const PREVIEW_WIDTH = 480;
const memory = new Map<string, { buffer: Buffer; at: number }>();
const inFlight = new Map<string, Promise<Buffer>>();
const MEMORY_TTL_MS = 30 * 60 * 1000;

export function chatPreviewVersion(path: string) {
  return createHash("md5").update(path).digest("hex").slice(0, 16);
}

/** A small WebP of an image, or of a PDF's first page. */
export async function chatAttachmentPreview(attachment: ChatAttachment): Promise<Buffer> {
  if (!attachment.path || (attachment.kind !== "image" && attachment.kind !== "pdf")) throw new Error("No preview for this file.");
  const version = chatPreviewVersion(attachment.path);
  const cached = memory.get(version);
  if (cached && Date.now() - cached.at < MEMORY_TTL_MS) return cached.buffer;
  const pending = inFlight.get(version);
  if (pending) return pending;

  const work = (async () => {
    const db = getGlashDbAdmin() as any;
    const previewPath = `chat-previews/${version}.webp`;
    const stored = await db.storage.from(BUCKET).download(previewPath).catch(() => ({ data: null }));
    if (stored?.data) return Buffer.from(await stored.data.arrayBuffer());

    const source = await downloadChatAttachment(attachment.path!);
    let preview: Buffer;
    if (attachment.kind === "pdf") {
      const { renderPageAsImage } = await import("unpdf");
      const page = Buffer.from(await renderPageAsImage(Uint8Array.from(source), 1, {
        width: PREVIEW_WIDTH * 2,
        canvasImport: () => import("@napi-rs/canvas"),
      }));
      preview = await sharp(page).resize({ width: PREVIEW_WIDTH, withoutEnlargement: true }).webp({ quality: 74 }).toBuffer();
    } else {
      preview = await sharp(source, { limitInputPixels: 80_000_000 }).rotate().resize({ width: PREVIEW_WIDTH, height: PREVIEW_WIDTH, fit: "inside", withoutEnlargement: true }).webp({ quality: 74 }).toBuffer();
    }
    await db.storage.from(BUCKET).upload(previewPath, preview, { contentType: "image/webp", upsert: true, cacheControl: "31536000" }).catch(() => undefined);
    return preview;
  })();
  inFlight.set(version, work);
  try {
    const buffer = await work;
    memory.set(version, { buffer, at: Date.now() });
    if (memory.size > 300) memory.delete(memory.keys().next().value as string);
    return buffer;
  } finally {
    inFlight.delete(version);
  }
}

/** Where the web and the app fetch an attachment's preview and download from. */
export function chatAttachmentLinks(scope: ChatAttachmentScope, messageId: string) {
  const base = `/api/chat/attachments/${messageId}?scope=${scope}`;
  return { preview: `${base}&preview=1`, download: `${base}&download=1`, open: base };
}
