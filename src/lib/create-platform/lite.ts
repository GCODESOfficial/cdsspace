import "server-only";

import sharp from "sharp";
import type { CreateCreation } from "@/lib/create-platform/catalog";

/**
 * Creations for the mobile app's lists (`?lite=1`). Image tools keep their result in the
 * creation itself as a base64 data URL, so 24 recent creations could add up to tens of MB:
 * the app timed out opening Create Studio. Here every long value is left out and the first
 * image becomes a small WebP `previewDataUrl`; `trimmed: true` tells the app to fetch the
 * whole creation (GET /api/create/creations?id=) when it is opened.
 */

const BIG = 4000; // characters
const PREVIEW_SIZE = 320;
const RASTER = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i;
const SVG_DATA = /^data:image\/svg\+xml;base64,/i;

function imageBytes(value: string): Buffer | null {
  if (RASTER.test(value) || SVG_DATA.test(value)) return Buffer.from(value.slice(value.indexOf(",") + 1), "base64");
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(value)) return Buffer.from(value);
  return null;
}

async function preview(bytes: Buffer): Promise<string | undefined> {
  try {
    const out = await sharp(bytes, { limitInputPixels: 80_000_000 })
      .resize({ width: PREVIEW_SIZE, height: PREVIEW_SIZE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
    return `data:image/webp;base64,${out.toString("base64")}`;
  } catch {
    return undefined;
  }
}

export async function liteCreation(creation: CreateCreation): Promise<CreateCreation> {
  const output: Record<string, unknown> = {};
  let trimmed = false;
  let previewSource: Buffer | null = null;
  for (const [key, value] of Object.entries(creation.output || {})) {
    if (typeof value === "string" && value.length > BIG) {
      trimmed = true;
      previewSource ||= imageBytes(value);
      continue;
    }
    if (value && typeof value === "object" && JSON.stringify(value).length > BIG) {
      trimmed = true;
      continue;
    }
    output[key] = value;
  }
  if (!trimmed) return creation;
  output.trimmed = true;
  if (previewSource) {
    const small = await preview(previewSource);
    if (small) output.previewDataUrl = small;
  }
  return { ...creation, output };
}

export function liteCreations(creations: CreateCreation[]) {
  return Promise.all(creations.map(liteCreation));
}

export const wantsLite = (request: Request) => new URL(request.url).searchParams.get("lite") === "1";
