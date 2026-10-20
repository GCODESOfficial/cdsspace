/**
 * Shared chat attachment size limits.
 *
 * Per CDS Space policy: keep large media out of chat storage. Images cap at
 * 6MB, videos at 150MB; anything bigger should go to Google Drive with a shared
 * link pasted into the chat. Used by both the client (instant feedback) and the
 * upload route (authoritative enforcement) so they never disagree.
 */
export type ChatUploadKind = "image" | "video" | "audio" | "other";

export const CHAT_UPLOAD_LIMITS: Record<ChatUploadKind, number> = {
  image: 6 * 1024 * 1024,   // 6 MB
  video: 150 * 1024 * 1024, // 150 MB
  // A voice note is minutes of speech, not media: generous for a long message
  // and still far below the video cap.
  audio: 25 * 1024 * 1024,  // 25 MB
  other: 25 * 1024 * 1024,  // 25 MB (PDFs, docs)
};

export const CHAT_UPLOAD_LIMIT_LABEL: Record<ChatUploadKind, string> = {
  image: "6MB",
  video: "150MB",
  audio: "25MB",
  other: "25MB",
};

export function chatUploadKind(mime: string): ChatUploadKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "other";
}

/**
 * A WhatsApp or Telegram chat export shared in from the app ("WhatsApp Chat - Ada.zip",
 * "_chat.txt", Telegram's result.json). Exported with media it is the whole chat's photos,
 * videos and voice notes in one file, so it gets the video allowance, not the 25MB file cap.
 */
export const CHAT_EXPORT_LIMIT = 150 * 1024 * 1024; // 150 MB
// Spaces may arrive as "-" or "_" (the app's cached copy of a shared file).
const CHAT_EXPORT_NAME = /whatsapp[\s_-]*chat|cds[\s_-]*space[\s_-]*chat|_chat\.txt$|chatexport|telegram|result\.json$/i;
export function isChatExportName(name: string | null | undefined) {
  return !!name && CHAT_EXPORT_NAME.test(name) && /\.(zip|txt|json)$/i.test(name);
}

const NOUN: Record<ChatUploadKind, string> = { image: "Images", video: "Videos", audio: "Voice notes", other: "Files" };

/**
 * Validate a chat upload by size + type. On failure the message tells the user
 * to switch to Google Drive, per the file-sharing policy.
 */
export function validateChatUpload(
  size: number,
  mime: string,
  name?: string | null,
): { ok: true; kind: ChatUploadKind; maxBytes: number } | { ok: false; error: string } {
  const kind = chatUploadKind(mime);
  const chatExport = kind === "other" && isChatExportName(name);
  const limit = chatExport ? CHAT_EXPORT_LIMIT : CHAT_UPLOAD_LIMITS[kind];
  if (size > limit) {
    return {
      ok: false,
      error: chatExport
        ? "Exported chats must be 150MB or smaller. Export the chat again without media, or with fewer days of messages."
        : `${NOUN[kind]} must be ${CHAT_UPLOAD_LIMIT_LABEL[kind]} or smaller. For anything larger, upload it to Google Drive and paste the share link in the chat instead.`,
    };
  }
  return { ok: true, kind, maxBytes: limit };
}
