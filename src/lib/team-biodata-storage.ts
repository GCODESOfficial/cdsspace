/**
 * The two images a biodata record carries: a passport photograph and a
 * signature.
 *
 * Both go into the private HR bucket, under a path keyed by the team member,
 * and are only ever served by a route that has checked who is asking. Neither
 * is a document, so both are put through the image check rather than the
 * general upload one: a passport photograph that is really a PDF, or a
 * signature that is really an HTML file, has nothing to do with a person's
 * record and everything to do with getting a file onto our storage.
 *
 * The image check re-encodes what it accepts, so what is stored is a clean
 * raster built from the pixels rather than the file that was handed over,
 * with whatever was riding along in its metadata left behind.
 */
import "server-only";

import { randomUUID } from "node:crypto";

import { getGlashDbAdmin } from "@/lib/glashdb";
import { assertSafeImage, UploadSecurityError } from "@/lib/upload-security";
import { HR_PERSONNEL_BUCKET } from "@/lib/hr-personnel-storage";

export { UploadSecurityError };

/** A passport photograph is a photograph; a signature is a small flat image. */
const LIMITS = {
  passport: { maxBytes: 8 * 1024 * 1024, maxDimension: 4000 },
  signature: { maxBytes: 4 * 1024 * 1024, maxDimension: 4000 },
} as const;

export type BiodataFileKind = keyof typeof LIMITS;

export async function storeBiodataImage(input: {
  file: Blob;
  teamMemberId: string;
  kind: BiodataFileKind;
}): Promise<{ storagePath: string; mime: string; fileName: string }> {
  const limits = LIMITS[input.kind];
  const safe = await assertSafeImage(input.file, {
    maxBytes: limits.maxBytes,
    maxDimension: limits.maxDimension,
  });

  const storagePath = `biodata/${input.teamMemberId}/${input.kind}-${randomUUID()}.${safe.ext}`;
  const storage = getGlashDbAdmin() as unknown as {
    storage: { from: (bucket: string) => { upload: (path: string, body: Buffer, opts: Record<string, unknown>) => Promise<{ error: { message: string } | null }> } };
  };
  const { error } = await storage.storage.from(HR_PERSONNEL_BUCKET).upload(storagePath, safe.buffer, {
    contentType: safe.contentType,
    upsert: false,
  });
  if (error) throw new Error(error.message);

  return {
    storagePath,
    mime: safe.contentType,
    fileName: `${input.kind}.${safe.ext}`,
  };
}

/**
 * A signature drawn on screen arrives as a data URL rather than a file.
 *
 * It is turned into a real file and put through exactly the same check: the
 * canvas is in the browser, so what reaches here is whatever the page chose
 * to send, which is not the same thing as what somebody drew.
 */
export async function storeDrawnSignature(input: {
  dataUrl: string;
  teamMemberId: string;
}): Promise<{ storagePath: string; mime: string; fileName: string }> {
  const match = /^data:image\/(png|webp|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(input.dataUrl || "").trim());
  if (!match) throw new UploadSecurityError("That signature could not be read. Draw it again or upload an image.");
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length) throw new UploadSecurityError("That signature is empty. Draw it again.");
  if (buffer.length > LIMITS.signature.maxBytes) throw new UploadSecurityError("That signature is too large.");

  const blob = new Blob([new Uint8Array(buffer)], { type: `image/${match[1]}` });
  return storeBiodataImage({ file: blob, teamMemberId: input.teamMemberId, kind: "signature" });
}

/** Fetches one stored image. The caller must already have checked the reader. */
export async function readBiodataImage(storagePath: string): Promise<Buffer | null> {
  const storage = getGlashDbAdmin() as unknown as {
    storage: { from: (bucket: string) => { download: (path: string) => Promise<{ data: Blob | null; error: unknown }> } };
  };
  const { data, error } = await storage.storage.from(HR_PERSONNEL_BUCKET).download(storagePath);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

/** Removes a replaced image, so an old passport photograph does not linger. */
export async function removeBiodataImage(storagePath: string | null | undefined) {
  if (!storagePath) return;
  const storage = getGlashDbAdmin() as unknown as {
    storage: { from: (bucket: string) => { remove: (paths: string[]) => Promise<unknown> } };
  };
  await storage.storage.from(HR_PERSONNEL_BUCKET).remove([storagePath]).catch(() => undefined);
}
