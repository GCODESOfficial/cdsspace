import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { deliveryPreviewVersion, getOrCreateDeliveryImagePreview } from "@/lib/delivery-previews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MIME_BY_EXTENSION: Record<string, string> = {
  ai: "application/postscript", csv: "text/csv; charset=utf-8",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  eps: "application/postscript", gif: "image/gif", jpeg: "image/jpeg", jpg: "image/jpeg",
  json: "application/json; charset=utf-8", mov: "video/quicktime", mp4: "video/mp4",
  pdf: "application/pdf", png: "image/png",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  psd: "image/vnd.adobe.photoshop", svg: "image/svg+xml", txt: "text/plain; charset=utf-8",
  webp: "image/webp", xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", zip: "application/zip",
};

function effectiveMimeType(stored: string | null, blob: string, fileName: string) {
  const generic = new Set(["application/octet-stream", "binary/octet-stream"]);
  const storedType = stored?.trim().toLowerCase();
  if (storedType && !generic.has(storedType)) return stored!;
  const blobType = blob?.trim().toLowerCase();
  if (blobType && !generic.has(blobType)) return blob;
  return MIME_BY_EXTENSION[fileName.split(".").pop()?.toLowerCase() || ""] || "application/octet-stream";
}

function canRenderInline(mimeType: string) {
  const base = mimeType.split(";", 1)[0].toLowerCase();
  return base === "application/pdf" || base.startsWith("image/") || base.startsWith("text/") || base.startsWith("video/");
}

/**
 * One delivery file, for a reviewer who is approving it.
 *
 * The bytes are streamed through this endpoint rather than from a storage
 * link, so seeing the work always requires an admin session: an unreleased
 * delivery must not become readable by anyone holding a URL.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; fileId: string }> }) {
  const { denied } = await requireAdmin(req, "deliveries");
  if (denied) return denied;

  const { id, fileId } = await params;
  if (!UUID.test(id) || !UUID.test(fileId)) return new NextResponse("File not found", { status: 404 });

  const file = await glashMaybeOne<{
    file_name: string; storage_bucket: string; storage_path: string;
    mime_type: string | null; file_kind: string;
  }>(
    `select f.file_name, f.storage_bucket, f.storage_path, f.mime_type, f.file_kind
       from public.client_delivery_files f
      where f.id = $1::uuid and f.delivery_id = $2::uuid
      limit 1`,
    [fileId, id],
  );
  if (!file) return new NextResponse("File not found", { status: 404 });

  const url = new URL(req.url);

  // A thumbnail for the grid: a re-encoded, bounded image rather than the
  // full-resolution original, which can be hundreds of megabytes.
  if (url.searchParams.get("preview") === "1" && file.file_kind === "image") {
    const etag = `"delivery-preview-${fileId}-${deliveryPreviewVersion(file.storage_path)}"`;
    if (req.headers.get("if-none-match") === etag) {
      return new NextResponse(null, { status: 304, headers: { ETag: etag, "Cache-Control": "private, max-age=31536000, immutable" } });
    }
    try {
      const preview = await getOrCreateDeliveryImagePreview({
        bucket: file.storage_bucket,
        fileId,
        sourcePath: file.storage_path,
      });
      return new NextResponse(Uint8Array.from(preview.buffer), {
        headers: {
          "Content-Type": "image/webp",
          "Content-Length": String(preview.buffer.length),
          "Content-Disposition": "inline",
          "Cache-Control": "private, max-age=31536000, immutable",
          ETag: etag,
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new NextResponse("Preview is temporarily unavailable", { status: 503 });
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const storage = getGlashDbAdmin() as any;
  const { data, error } = await storage.storage.from(file.storage_bucket).download(file.storage_path);
  if (error || !data) return new NextResponse("File is temporarily unavailable", { status: 503 });

  const mimeType = effectiveMimeType(file.mime_type, data.type, file.file_name);
  const download = url.searchParams.get("download") === "1";
  const disposition = !download && canRenderInline(mimeType) ? "inline" : "attachment";
  const asciiName = file.file_name.normalize("NFKD").replace(/[^a-z0-9._-]+/gi, "-").slice(0, 160) || "delivery-file";
  // A browser will not run its PDF viewer under a sandbox CSP, so a PDF only
  // restricts who may frame it.
  const isPdf = mimeType.split(";", 1)[0].trim().toLowerCase() === "application/pdf";

  return new NextResponse(data.stream(), {
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(data.size),
      "Content-Disposition": `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
      "Cache-Control": "private, no-store, max-age=0",
      "Content-Security-Policy": isPdf ? "frame-ancestors 'self'" : "default-src 'none'; sandbox",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
