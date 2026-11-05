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

/**
 * Where a chat attachment lives.
 *
 * New files go to the private `chat-attachments` bucket, which only this
 * module can read, so the route's permission check is the only way to the
 * bytes. Attachments stored before that change are still in the public
 * `media` bucket and are still served, so no old conversation loses its
 * files; nothing new is written there.
 */
export const CHAT_ATTACHMENT_BUCKET = "chat-attachments";
const BUCKET_MARKERS: Array<{ bucket: string; marker: string }> = [
  { bucket: CHAT_ATTACHMENT_BUCKET, marker: `/storage/v1/object/public/${CHAT_ATTACHMENT_BUCKET}/` },
  { bucket: CHAT_ATTACHMENT_BUCKET, marker: `/storage/v1/object/${CHAT_ATTACHMENT_BUCKET}/` },
  { bucket: "media", marker: "/storage/v1/object/public/media/" },
];

/** The bucket and path behind a CDS chat attachment URL, or null. */
export function chatAttachmentLocation(publicUrl: string | null | undefined): { bucket: string; path: string } | null {
  if (!publicUrl) return null;
  let pathname = "";
  try { pathname = new URL(publicUrl).pathname; } catch { return null; }
  for (const { bucket, marker } of BUCKET_MARKERS) {
    const index = pathname.indexOf(marker);
    if (index < 0) continue;
    const path = decodeURIComponent(pathname.slice(index + marker.length));
    // Only this folder, and never a path that climbs out of it.
    if (!path.startsWith("chat-attachments/") || path.includes("..")) return null;
    return { bucket, path };
  }
  return null;
}

/** The storage path behind a CDS chat attachment URL, or null for anything else. */
export function chatAttachmentPath(publicUrl: string | null | undefined) {
  return chatAttachmentLocation(publicUrl)?.path ?? null;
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
  /** Which bucket holds it: the private one, or `media` for older files. */
  bucket: string;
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
  const located = chatAttachmentLocation(url);
  const path = located?.path ?? null;
  const name = (fileName || nameFromBody(body) || (path || url).split("/").pop()?.split("?")[0] || "attachment").slice(0, 200);
  const mime = effectiveMimeType(mimeType, fileName || name || url);
  return { messageId: id, scope, url, path, bucket: located?.bucket ?? CHAT_ATTACHMENT_BUCKET, fileName: name, mimeType: mime, kind: attachmentKind(mime), sizeBytes: size ? Number(size) : null };
}

/**
 * The bytes, from whichever bucket this attachment is in.
 *
 * Files written before attachments became private are in `media`; everything
 * since is in the private bucket. Both are read with the service role here,
 * after the caller has been checked, so neither is reachable without passing
 * that check.
 */
export async function downloadChatAttachment(path: string, bucket: string = CHAT_ATTACHMENT_BUCKET) {
  const db = getGlashDbAdmin() as any;
  const buckets = bucket === "media" ? ["media", CHAT_ATTACHMENT_BUCKET] : [CHAT_ATTACHMENT_BUCKET, "media"];
  for (const candidate of buckets) {
    const { data } = await db.storage.from(candidate).download(path).catch(() => ({ data: null }));
    if (data) return Buffer.from(await data.arrayBuffer());
  }
  throw new Error("The file is no longer available.");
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
    const stored = await db.storage.from(CHAT_ATTACHMENT_BUCKET).download(previewPath).catch(() => ({ data: null }));
    if (stored?.data) return Buffer.from(await stored.data.arrayBuffer());
    const legacy = await db.storage.from("media").download(previewPath).catch(() => ({ data: null }));
    if (legacy?.data) return Buffer.from(await legacy.data.arrayBuffer());

    const source = await downloadChatAttachment(attachment.path!, attachment.bucket);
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
    // Thumbnails are derived from private files, so they are private too.
    await db.storage.from(CHAT_ATTACHMENT_BUCKET).upload(previewPath, preview, { contentType: "image/webp", upsert: true, cacheControl: "31536000" }).catch(() => undefined);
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
