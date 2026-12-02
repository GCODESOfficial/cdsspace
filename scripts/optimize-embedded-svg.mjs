/**
 * Re-encodes the rasters embedded inside SVG files.
 *
 * A photograph saved out of a design tool as SVG is a PNG in an XML envelope.
 * It cannot be compressed by the server, cannot be served as WebP by the
 * browser, and cannot be resized. public/optimized/about/godsgift-etuk.svg was
 * 1.4MB of exactly this, and it still gzipped to 1MB because base64 of a PNG
 * is already incompressible.
 *
 * Each embedded image is decoded, resized to the size it is actually drawn at,
 * re-encoded as WebP and put back. The file keeps its name and its vector
 * parts, so nothing that references it has to change.
 */
import { readFileSync, writeFileSync, statSync } from "node:fs";
import sharp from "sharp";

const apply = process.argv.includes("--apply");
/**
 * Leaves the pixel dimensions alone and only re-encodes.
 *
 * An <image> without its own width and height is laid out from the raster's
 * intrinsic size, so shrinking the raster moves the picture. Eight files drew
 * differently for exactly that reason, godsgift-etuk.svg among them. For those
 * the format change alone is worth having.
 */
const keepSize = process.argv.includes("--keep-size");
const files = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean);

let before = 0, after = 0, changed = 0;

for (const file of files) {
  const original = readFileSync(file, "utf8");
  if (!/data:image\/(png|jpe?g|webp);base64,/.test(original)) continue;

  // The width the SVG is drawn at, so a 3000px photo in a 600px box stops
  // carrying five times the pixels it can show.
  const declared = Number(original.match(/<svg[^>]*\swidth="(\d+(?:\.\d+)?)"/)?.[1] || 0);

  let out = original;
  let failed = false;
  // WebP is included because being WebP already is no guarantee of being the
  // right size: images/Team 1.svg held a 417KB image to draw it 305px wide.
  const matches = [...original.matchAll(/data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)/g)];

  for (const match of matches) {
    try {
      const input = Buffer.from(match[2], "base64");
      const meta = await sharp(input).metadata();
      // Twice the drawn width, so it still looks right on a retina screen.
      const cap = keepSize ? 0 : (declared ? Math.round(declared * 2) : 0);
      let pipeline = sharp(input);
      if (cap && meta.width && meta.width > cap) pipeline = pipeline.resize(cap);
      const webp = await pipeline.webp({ quality: 82, effort: 6 }).toBuffer();
      const replacement = `data:image/webp;base64,${webp.toString("base64")}`;
      if (replacement.length >= match[0].length) continue;
      out = out.replace(match[0], replacement);
    } catch (error) {
      failed = true;
      console.log(`  skipped ${file}: ${error.message}`);
      break;
    }
  }
  if (failed || out === original) continue;

  const sizeBefore = statSync(file).size;
  const sizeAfter = Buffer.byteLength(out);
  if (sizeAfter >= sizeBefore) continue;
  before += sizeBefore; after += sizeAfter; changed += 1;
  console.log(`${String(Math.round(sizeBefore / 1024)).padStart(6)}K -> ${String(Math.round(sizeAfter / 1024)).padStart(6)}K  ${file}`);
  if (apply) writeFileSync(file, out);
}

console.log(`\n${changed} files: ${Math.round(before / 1024)}K -> ${Math.round(after / 1024)}K (saved ${Math.round((before - after) / 1024)}K)`);
console.log(apply ? "written" : "dry run, nothing written. re-run with --apply");
