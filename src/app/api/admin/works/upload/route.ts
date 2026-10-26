import { NextRequest, NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import { optimize } from "svgo";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { getAdminSession } from "@/lib/admin-session";
import { hasPermission } from "@/lib/admin-permissions";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_FOLDERS = new Set(["covers", "works"]);
/**
 * The portfolio holds the work itself, at the size it was made.
 *
 * These limits are deliberately far above the rest of the product: a case
 * study carries print-resolution artwork, film, three dimensional scenes and
 * full press-ready PDFs, and shrinking any of that to fit a general purpose
 * cap would defeat the point of showing the work at all.
 */
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

/**
 * Single-file upload for the portfolio "Works" feature.
 *
 * Runs server-side with the GlashDB service-role client so uploads bypass
 * storage RLS (the old client-side `supabase.storage` upload from the browser
 * used the anon key and silently failed). POST multipart/form-data
 * { file, folder } → { ok, url }.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (session.role !== "super_admin" && !hasPermission(session.permissions, "upload_works.create")) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const storage: any = getGlashDbAdmin();
  if (!storage?.storage) {
    return NextResponse.json({ ok: false, error: "Storage is not configured." }, { status: 500 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid upload payload." }, { status: 400 });
  }

  const file = form.get("file");
  const folderRaw = String(form.get("folder") || "works");
  const folder = ALLOWED_FOLDERS.has(folderRaw) ? folderRaw : "works";

  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ ok: false, error: "A file is required." }, { status: 400 });
  }
  const declaredVideo = file.type.startsWith("video/");
  const maxBytes = declaredVideo ? MAX_VIDEO_BYTES : MAX_BYTES;
  if (file.size > maxBytes) {
    const limit = Math.floor(maxBytes / 1024 / 1024);
    const actual = (file.size / 1048576).toFixed(1);
    return NextResponse.json(
      { ok: false, error: `${file.name} is ${actual}MB. ${declaredVideo ? "Videos" : "Files"} must be ${limit}MB or smaller.` },
      { status: 413 },
    );
  }

  let safe: Awaited<ReturnType<typeof assertSafeUpload>>;
  try {
    safe = await assertSafeUpload(file, {
      // A cover can be a video played on loop in the gallery, and a case study
      // can carry three dimensional work, so the gate verifies each container
      // the same way it verifies an image.
      allow: ["image", "pdf", "design", "video", "audio"],
      maxBytes,
      // No dimension cap: a portfolio piece is whatever size it was made at.
      imageMaxDimension: null,
      // Metadata only is read at this size, never a full decode, because the
      // bytes are kept as they are (below). Reading a header costs nothing
      // whatever the picture measures.
      imageMaxInputPixels: 900_000_000,
      // The original pixels are kept. Re-encoding would quietly resample a
      // designer's artwork, and decoding a print-resolution image to do it is
      // what exhausted the server and made uploads fail outright. The magic
      // byte check and the malware scan still run on every file.
      preserveImageBytes: true,
    });
    if (!safe.contentType.startsWith("video/") && safe.buffer.byteLength > MAX_BYTES) {
      throw new UploadSecurityError(`Portfolio files other than video must be ${Math.floor(MAX_BYTES / 1024 / 1024)}MB or smaller.`, 413);
    }
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Upload blocked." },
      { status: error instanceof UploadSecurityError ? error.status : 400 },
    );
  }
  const path = `${folder}/${uuidv4()}.${safe.ext}`;

  // Optimise SVGs the same way the legacy server helper did; everything else
  // uploads as-is.
  let contentType = safe.contentType;
  let body: Buffer;
  if (safe.ext === "svg") {
    try {
      const source = safe.buffer.toString("utf8");
      const optimized = optimize(source, { multipass: true });
      body = Buffer.from("data" in optimized ? optimized.data : source);
      contentType = "image/svg+xml";
    } catch {
      body = safe.buffer;
    }
  } else {
    body = safe.buffer;
  }

  const { error } = await storage.storage.from("media").upload(path, body, { contentType, upsert: false });
  if (error) {
    return NextResponse.json({ ok: false, error: error.message || "Upload failed." }, { status: 500 });
  }

  const { data } = storage.storage.from("media").getPublicUrl(path);
  return NextResponse.json({ ok: true, url: data.publicUrl });
}
