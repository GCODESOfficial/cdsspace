/**
 * Proves each re-encoded SVG still draws what it drew before, in a browser.
 *
 * The first attempt at this used librsvg, which cannot draw a WebP embedded in
 * an SVG at all. Several of these files already held WebP before anything was
 * touched, so they rendered blank both before and after and the comparison
 * reported them identical. A check that passes a blank page is worse than no
 * check, because it is believed.
 *
 * Chrome draws what the visitor sees, so that is what compares them.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer";

const apply = process.argv.includes("--apply");
/**
 * -z and quotepath=false, because git escapes a path with a non-ASCII
 * character into C-style quotes by default. Two files under a folder whose
 * name carries an emoji came back as "public/extra-section/\342\235\207..."
 * and every git command given that name failed, so both skipped the check
 * silently. One of them was blank.
 */
const files = execFileSync("git", ["-c", "core.quotepath=false", "diff", "--name-only", "-z", "--", "public"], { encoding: "utf8" })
  .split("\0").map((l) => l.trim()).filter((l) => l.endsWith(".svg"));

const dir = mkdtempSync(path.join(tmpdir(), "svgcheck-"));
const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: "new", args: ["--no-sandbox", "--force-device-scale-factor=1"],
});
const page = await browser.newPage();
await page.setViewport({ width: 320, height: 320 });

async function shoot(svg, name) {
  const file = path.join(dir, `${name}.svg`);
  writeFileSync(file, svg);
  await page.goto(`file://${file}`, { waitUntil: "networkidle0" });
  // Give the decoder a moment; a half-decoded image is not a comparison.
  await new Promise((r) => setTimeout(r, 120));
  return page.screenshot({ type: "png" });
}

const reverted = [], kept = [];
let index = 0;
for (const file of files) {
  index += 1;
  let beforeShot, afterShot;
  try {
    const original = execFileSync("git", ["show", `HEAD:${file}`], { maxBuffer: 1 << 28 }).toString("utf8");
    beforeShot = await shoot(original, `b${index}`);
    afterShot = await shoot(readFileSync(file, "utf8"), `a${index}`);
  } catch (error) {
    reverted.push([file, `could not be compared: ${error.message}`]);
    continue;
  }
  const sharp = (await import("sharp")).default;
  const a = await sharp(beforeShot).resize(260, 260, { fit: "fill" }).flatten({ background: "#fff" }).raw().toBuffer();
  const b = await sharp(afterShot).resize(260, 260, { fit: "fill" }).flatten({ background: "#fff" }).raw().toBuffer();

  // A page that drew nothing proves nothing, so it is not allowed to pass.
  const ink = a.reduce((total, value) => total + (255 - value), 0) / a.length;
  if (ink < 1) { reverted.push([file, "the original drew nothing in the browser, so nothing could be proven"]); continue; }

  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff += Math.abs(a[i] - b[i]);
  const mean = diff / a.length;
  if (mean > 4) { reverted.push([file, `it draws differently (mean pixel change ${mean.toFixed(1)})`]); continue; }
  kept.push([file, mean]);
}
await browser.close();

for (const [file, reason] of reverted) {
  console.log(`REVERT  ${file}\n        ${reason}`);
  if (apply) execFileSync("git", ["checkout", "--", file]);
}
console.log(`\nkept ${kept.length}, reverted ${reverted.length}`);
if (kept.length) console.log(`worst kept difference: ${Math.max(...kept.map((e) => e[1])).toFixed(2)} of 255`);
console.log(apply ? "reverts written" : "dry run. re-run with --apply");
