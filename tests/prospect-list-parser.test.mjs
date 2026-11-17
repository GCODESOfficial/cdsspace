import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Reading a prospect list.
 *
 * The risk this guards is not a crash. It is a hundred rows that import
 * cleanly and wrongly: a phone number filed as a company name, "TBD - Verify
 * Official URL" saved as a website, a placeholder treated as a real email. Each
 * of those is silent, and each is found later by someone ringing a number that
 * was never a number.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-prospect-import-"));
const bundle = path.join(work, "prospect-import.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/prospect-list-parser.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
});
const { parseProspectRows, dedupeProspects } = await import(pathToFileURL(bundle).href);

test("a spreadsheet pasted with its headings is read by the headings", () => {
  const pasted = [
    "Brand Name\tCity / Town\tPrimary Phone\tPrimary Email\tRecommended CDS Service Fit",
    "Hotel Lahana\tUyo\t0707 577 7866\tinfo@hotellahana.com\tSocial Media Retainer",
    "Ibom Air\tUyo\t0814 272 1159\tinfo@ibomair.com\tCorporate Identity",
  ].join("\n");

  const reading = parseProspectRows(pasted);
  assert.equal(reading.shape, "table");
  assert.equal(reading.rows.length, 2);
  assert.equal(reading.rows[0].display_name, "Hotel Lahana");
  assert.equal(reading.rows[0].location, "Uyo");
  assert.equal(reading.rows[0].phone, "0707 577 7866");
  assert.equal(reading.rows[0].email, "info@hotellahana.com");
  assert.equal(reading.rows[0].next_action, "Social Media Retainer");
  assert.equal(reading.rows[1].display_name, "Ibom Air");
});

test("placeholders are never stored as if they were facts", () => {
  // Straight from the research sheet: most of a row can be "we do not know".
  const pasted = [
    "Brand Name\tWebsite / Social Link\tPrimary Email\tPrimary Phone",
    "Alpha Pharmacy\tTBD - Verify Official URL\tNot confirmed\t0707 339 1091",
  ].join("\n");

  const [row] = parseProspectRows(pasted).rows;
  assert.equal(row.display_name, "Alpha Pharmacy");
  assert.equal(row.website, "", "TBD is a note to a researcher, not a website");
  assert.equal(row.email, "", "'Not confirmed' is not an email address");
  assert.equal(row.phone, "0707 339 1091");
});

test("a line with no headings is read by what each value looks like", () => {
  const pasted = "Monty Suites | montysuites.com | reservations.calabar@montysuites.com | 0703 404 4047 | Calabar";
  const [row] = parseProspectRows(pasted).rows;
  assert.equal(row.display_name, "Monty Suites");
  assert.equal(row.website, "montysuites.com");
  assert.equal(row.email, "reservations.calabar@montysuites.com");
  assert.equal(row.phone, "0703 404 4047");
  // Anything it could not place is kept rather than dropped.
  assert.match(row.notes, /Calabar/);
});

test("a social link is not filed as a website", () => {
  const pasted = "Pearls Event | https://www.instagram.com/pearlsevent | chioma@example.com";
  const [row] = parseProspectRows(pasted).rows;
  assert.equal(row.social_url, "https://www.instagram.com/pearlsevent");
  assert.equal(row.website, "", "an Instagram page is not a company website");
});

test("details typed as fields are read as one prospect each", () => {
  const typed = [
    "Name: Emerald Hotels Ltd",
    "Email: reservations@emeraldhotelslimited.com",
    "Phone: 0803 099 1610",
    "City: Port Harcourt",
    "",
    "Name: Oak Haven Hotel",
    "Email: frontdesk@oakhavenhotels.com",
  ].join("\n");

  const reading = parseProspectRows(typed);
  assert.equal(reading.shape, "fields");
  assert.equal(reading.rows.length, 2);
  assert.equal(reading.rows[0].display_name, "Emerald Hotels Ltd");
  assert.equal(reading.rows[0].location, "Port Harcourt");
  assert.equal(reading.rows[1].display_name, "Oak Haven Hotel");
});

test("page furniture is not imported as companies", () => {
  const messy = [
    "CDS SPACE - ACTIVE REACHABLE PROSPECTS (S/N 1-115)",
    "Arranged by State, Priority Tier, and Contact Readiness",
    "S/N\tState\tBrand Name\tPrimary Email",
    "1\tAkwa Ibom\tEni Stores\tinfo@enistores.com",
    "   ",
    "42",
  ].join("\n");

  const reading = parseProspectRows(messy);
  assert.equal(reading.rows.length, 1);
  assert.equal(reading.rows[0].display_name, "Eni Stores");
});

test("a line with no company name is reported, not guessed at", () => {
  const pasted = [
    "Brand Name\tPrimary Email",
    "\tstray@example.com",
  ].join("\n");
  const reading = parseProspectRows(pasted);
  assert.equal(reading.rows.length, 0);
  assert.equal(reading.skipped.length, 1);
  assert.match(reading.skipped[0].reason, /No company name/);
});

test("the same company twice becomes one row that knows more", () => {
  // Research lists repeat a company across sources, each with a different gap.
  const rows = [
    { ...blank(), display_name: "Gaccom Rice", phone: "0903 299 7114" },
    { ...blank(), display_name: "gaccom rice", email: "admin@gaccomenterprises.com" },
  ];
  const merged = dedupeProspects(rows);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].phone, "0903 299 7114");
  assert.equal(merged[0].email, "admin@gaccomenterprises.com");
});

test("two brands that share a switchboard stay two prospects", () => {
  // Gaccom Enterprises and Gaccom Rice are one group and two companies.
  const rows = [
    { ...blank(), display_name: "Gaccom Enterprises", email: "gaccomenterprises@gmail.com" },
    { ...blank(), display_name: "Gaccom Rice", email: "gaccomenterprises@gmail.com" },
  ];
  assert.equal(dedupeProspects(rows).length, 2);
});

function blank() {
  return { display_name: "", company_name: "", website: "", social_url: "", email: "", phone: "", location: "", notes: "", next_action: "" };
}

test("an address broken across a line is closed up, not stored with a gap", () => {
  // A narrow column wraps a long address mid-word on export. No email holds a
  // space, so the gap is damage from the file rather than data.
  const rows = parseProspectRows([
    "Brand Name\tPrimary Email",
    "Golden Tulip\treservations@goldentulipportharcourt.co m",
  ].join("\n")).rows;
  assert.equal(rows[0].email, "reservations@goldentulipportharcourt.com");
});

test("two addresses in one cell are not welded into one", () => {
  // Closing the gap here would invent an address nobody can receive mail at.
  const rows = parseProspectRows([
    "Brand Name\tPrimary Email",
    "Oak Haven\tfrontdesk@oakhaven.com sales@oakhaven.com",
  ].join("\n")).rows;
  assert.equal(rows[0].email, "frontdesk@oakhaven.com");
});
