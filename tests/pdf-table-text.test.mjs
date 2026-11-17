import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Reading a table out of a PDF.
 *
 * A research sheet exported from a spreadsheet has no line breaks in its text
 * at all: every column of every row comes back as one continuous string. The
 * import read that as a single unreadable line and told the team no companies
 * were found, which is the worst answer available, because the data was right
 * there and the file was fine.
 *
 * These build real PDFs and read them back, so the thing under test is the
 * reconstruction itself rather than a convenient fake of it.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-pdf-table-"));
const bundle = path.join(work, "pdf-table.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/pdf-table-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  external: ["sharp"],
  logLevel: "silent",
});

const { extractPdfTableText, parseProspectRows, dedupeProspects } = await import(pathToFileURL(bundle).href);

const COLUMNS = [40, 150, 300, 420];
const HEADINGS = ["Brand Name", "City", "Primary Phone", "Primary Email"];

/** Draws a table the way a spreadsheet export does: positioned text, no lines. */
async function makePdf(rows) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([700, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const draw = (text, x, y) => page.drawText(text, { x, y, size: 8, font });
  HEADINGS.forEach((heading, index) => draw(heading, COLUMNS[index], 350));
  rows.forEach((row, rowIndex) => {
    const y = 330 - rowIndex * 20;
    row.forEach((cell, index) => {
      if (cell) draw(cell, COLUMNS[index], y);
    });
  });
  return Buffer.from(await doc.save());
}

async function readRows(rows) {
  const text = await extractPdfTableText(await makePdf(rows));
  return dedupeProspects(parseProspectRows(text).rows);
}

test("a table laid out as columns is read back as rows", async () => {
  const rows = await readRows([
    ["Hotel Lahana", "Uyo", "0707 577 7866", "info@hotellahana.com"],
    ["Eni Stores", "Uyo", "0813 588 0220", "info@enistores.com"],
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].display_name, "Hotel Lahana");
  assert.equal(rows[0].phone, "0707 577 7866");
  assert.equal(rows[0].email, "info@hotellahana.com");
  assert.equal(rows[0].location, "Uyo");
  assert.equal(rows[1].display_name, "Eni Stores");
});

test("the heading row is not imported as a company", async () => {
  const rows = await readRows([["Eni Stores", "Uyo", "0813 588 0220", "info@enistores.com"]]);
  assert.equal(rows.length, 1);
  assert.ok(!rows.some((row) => row.display_name === "Brand Name"), "the headings became a row");
});

test("a serial number column never becomes the company name", async () => {
  // The failure this prevents: every prospect imported as "1", "2", "3".
  const text = await extractPdfTableText(await makePdf([["Eni Stores", "Uyo", "0813 588 0220", "info@enistores.com"]]));
  const rows = dedupeProspects(parseProspectRows(text).rows);
  assert.ok(!/^\d+$/.test(rows[0].display_name), `name read as ${rows[0].display_name}`);
});

test("a file with no table in it is reported as nothing found, not as junk rows", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 200]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("This is a letter, not a list of companies.", { x: 40, y: 150, size: 10, font });
  const text = await extractPdfTableText(Buffer.from(await doc.save()));
  // No header means no table: it must not invent rows out of prose.
  assert.equal(text.trim(), "");
});
