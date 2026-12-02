"use client";

import { useState } from "react";
import { Download, ExternalLink, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Paperclip } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A chat attachment as a card: a thumbnail for images and PDFs, the file name
 * and size, and buttons to open or download it. Shared by team chat, client
 * project chat and admin-to-client chat. The links go through the
 * permission-checked attachment route, so they only work for people in the
 * conversation, and the download keeps the file's real name.
 */

export type ChatAttachmentScope = "team" | "direct";
type Tone = "mine" | "light" | "dark";

const EXTENSION_KIND: Record<string, string> = {
  png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image", heic: "image", avif: "image",
  pdf: "pdf", mp4: "video", mov: "video", webm: "video", mp3: "audio", m4a: "audio", wav: "audio", ogg: "audio",
  xls: "sheet", xlsx: "sheet", csv: "sheet", zip: "archive", rar: "archive",
};

function kindOf(mimeType: string | null | undefined, name: string) {
  const mime = mimeType || "";
  if (mime.startsWith("image/")) return "image";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return EXTENSION_KIND[name.split(/[?#]/)[0].split(".").pop()?.toLowerCase() || ""] || "file";
}

const KIND_LABEL: Record<string, string> = { image: "Image", pdf: "PDF", video: "Video", audio: "Audio", sheet: "Spreadsheet", archive: "Archive", file: "File" };
const KIND_ICON = { image: FileImage, pdf: FileText, video: FileVideo, audio: FileAudio, sheet: FileSpreadsheet, archive: FileArchive, file: Paperclip } as const;

/**
 * Only files CDS Space stores can be previewed and downloaded through the
 * route. Attachments now go to a private bucket, so their URL no longer
 * resolves on its own; older ones in the public media bucket still match, and
 * both are fetched through the permission-checked route either way.
 */
export function isHostedChatAttachment(url: string | null | undefined) {
  if (!url) return false;
  return url.includes("/chat-attachments/chat-attachments/")
    || url.includes("/object/public/chat-attachments/")
    || url.includes("/object/chat-attachments/")
    || url.includes("/storage/v1/object/public/media/chat-attachments/");
}

export function chatAttachmentHref(messageId: string, scope: ChatAttachmentScope, mode: "preview" | "download" | "open") {
  const base = `/api/chat/attachments/${messageId}?scope=${scope}`;
  return mode === "preview" ? `${base}&preview=1` : mode === "download" ? `${base}&download=1` : base;
}

function readableSize(bytes: number | null | undefined) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function displayName(fileName: string | null | undefined, url: string) {
  if (fileName) return fileName;
  try { return decodeURIComponent(new URL(url).pathname.split("/").pop() || "Attachment"); } catch { return "Attachment"; }
}

export function ChatAttachmentCard({ messageId, scope, url, fileName, mimeType, sizeBytes, tone = "light", expired = false }: {
  messageId: string;
  scope: ChatAttachmentScope;
  url: string;
  fileName?: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  tone?: Tone;
  expired?: boolean;
}) {
  const name = displayName(fileName, url);
  const kind = kindOf(mimeType, name || url);
  const hosted = isHostedChatAttachment(url) && !messageId.startsWith("temp");
  const [previewFailed, setPreviewFailed] = useState(false);
  const showPreview = hosted && !expired && !previewFailed && (kind === "image" || kind === "pdf");
  const Icon = KIND_ICON[kind as keyof typeof KIND_ICON] || Paperclip;
  const openHref = hosted ? chatAttachmentHref(messageId, scope, "open") : url;

  const surface = tone === "mine" ? "border-white/15 bg-white/10" : tone === "dark" ? "border-slate-700 bg-slate-900/55" : "border-slate-200 bg-slate-50/85";
  const title = tone === "mine" || tone === "dark" ? "text-white" : "text-[#0D1B39]";
  const muted = tone === "mine" ? "text-white/70" : tone === "dark" ? "text-slate-400" : "text-slate-500";
  const button = tone === "mine"
    ? "border-white/25 text-white hover:bg-white/10"
    : tone === "dark" ? "border-slate-600 text-slate-100 hover:bg-slate-800" : "border-slate-200 bg-white text-[#0A4FE8] hover:border-[#0A4FE8]";

  return (
    <div className={cn("mt-3 w-full max-w-[320px] overflow-hidden rounded-2xl border", surface, expired && "opacity-60")}>
      {showPreview && (
        <a href={openHref} target="_blank" rel="noopener noreferrer" className="block bg-black/5" aria-label={`Open ${name}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={chatAttachmentHref(messageId, scope, "preview")}
            alt={kind === "pdf" ? `First page of ${name}` : name}
            loading="lazy"
            onError={() => setPreviewFailed(true)}
            className="max-h-56 w-full object-cover object-top"
          />
        </a>
      )}
      <div className="flex items-center gap-3 p-3">
        <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl", tone === "mine" ? "bg-white/15 text-white" : tone === "dark" ? "bg-slate-800 text-white" : "bg-white text-[#0A4FE8]")}>
          <Icon className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-[12px] font-semibold", title)} title={name}>{name}</span>
          <span className={cn("block text-[11px]", muted)}>
            {expired ? "Attachments stay available in chat for 7 days." : [KIND_LABEL[kind], readableSize(sizeBytes)].filter(Boolean).join(" · ")}
          </span>
        </span>
      </div>
      {!expired && (
        <div className="flex gap-2 px-3 pb-3">
          <a href={openHref} target="_blank" rel="noopener noreferrer" className={cn("inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-[12px] font-semibold", button)}>
            <ExternalLink className="h-3.5 w-3.5" /> Open
          </a>
          {hosted && (
            <a href={chatAttachmentHref(messageId, scope, "download")} download={name} className={cn("inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-[12px] font-semibold", tone === "mine" ? "bg-white text-[#0A4FE8]" : "bg-[#0A4FE8] text-white")}>
              <Download className="h-3.5 w-3.5" /> Download
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/** A download link for an attachment already shown inline, such as a photo. */
export function ChatAttachmentDownload({ messageId, scope, url, fileName, tone = "light" }: { messageId: string; scope: ChatAttachmentScope; url: string; fileName?: string | null; tone?: Tone }) {
  if (!isHostedChatAttachment(url) || messageId.startsWith("temp")) return null;
  return (
    <a
      href={chatAttachmentHref(messageId, scope, "download")}
      download={displayName(fileName, url)}
      className={cn(
        "mt-2 inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold",
        tone === "mine" ? "bg-white/15 text-white hover:bg-white/25" : tone === "dark" ? "bg-slate-800 text-slate-100" : "bg-blue-50 text-[#0A4FE8] hover:bg-blue-100",
      )}
    >
      <Download className="h-3.5 w-3.5" /> Download
    </a>
  );
}
