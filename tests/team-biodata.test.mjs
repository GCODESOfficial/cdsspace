import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * The biodata record every team member completes.
 *
 * This holds the most sensitive data in the product in one row: a national
 * identification number, a salary account and somebody's health. The rules
 * below are the ones that stop it becoming a liability.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-biodata-"));
const bundle = path.join(work, "biodata.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/team-biodata-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

// The module graph opens a database pool when it loads. Nothing in this file
// runs a query, so a placeholder satisfies that check without pointing at
// anything real.
const PLACEHOLDER_DB = "postgres://unused:unused@127.0.0.1:1/unused";
process.env.GLASHDB_DIRECT_URL ||= PLACEHOLDER_DB;
process.env.GLASHDB_DATABASE_URL ||= PLACEHOLDER_DB;

const { cleanBiodataInput, missingFrom, biodataIsComplete, emptyBiodata, withoutBankAccess, BIODATA_WINDOW_DAYS } =
  await import(pathToFileURL(bundle).href);

const complete = () => ({
  ...emptyBiodata("11111111-1111-1111-1111-111111111111"),
  date_of_birth: "1994-04-12",
  place_of_birth: "Aba",
  state_of_origin: "Abia",
  nationality: "Nigerian",
  home_address: "12 Faulks Road",
  personal_phone: "08030000000",
  id_type: "nin",
  id_number: "12345678901",
  referees: [
    { name: "Ada Obi", occupation: "Accountant", phone: "0801", email: "", relationship: "Manager" },
    { name: "Tunde Bello", occupation: "Architect", phone: "", email: "t@example.com", relationship: "Mentor" },
  ],
  emergency_contacts: [{ name: "Chidi", relationship: "Brother", phone: "0803", alternate_phone: "", address: "Aba" }],
  passport_path: "p.webp",
  signature_path: "s.png",
  bank_confirmed_at: "2026-11-20T00:00:00Z",
});

test("the window is seven days", () => {
  assert.equal(BIODATA_WINDOW_DAYS, 7);
});

test("a full record is complete and an empty one is not", () => {
  assert.equal(biodataIsComplete(complete()), true);
  assert.ok(missingFrom(emptyBiodata("x")).length >= 9);
});

test("two usable references are required, and one is not enough", () => {
  const one = { ...complete(), referees: [complete().referees[0]] };
  assert.match(missingFrom(one).join(" "), /Two references/);
  // A name with no occupation and no way to reach them is not a reference.
  const hollow = { ...complete(), referees: [{ name: "A", occupation: "", phone: "", email: "", relationship: "" }, { name: "B", occupation: "", phone: "", email: "", relationship: "" }] };
  assert.match(missingFrom(hollow).join(" "), /Two references/);
});

test("an emergency contact without a number does not count", () => {
  const noPhone = { ...complete(), emergency_contacts: [{ name: "Chidi", relationship: "Brother", phone: "", alternate_phone: "", address: "" }] };
  assert.match(missingFrom(noPhone).join(" "), /emergency contact/i);
});

test("having no allergies and no conditions is a complete answer", () => {
  // Requiring these would teach everybody to type "none", which cannot be
  // told apart from never having been asked.
  const record = { ...complete(), allergies: [], health_notes: null };
  assert.equal(biodataIsComplete(record), true);
});

test("unconfirmed account details keep the record incomplete", () => {
  const record = { ...complete(), bank_confirmed_at: null };
  assert.match(missingFrom(record).join(" "), /account details/i);
});

test("a birth date that is impossible is discarded, not stored", () => {
  // A mistyped year is the most common error in this field and a silent one.
  assert.equal(cleanBiodataInput({ date_of_birth: "1894-01-01" }).date_of_birth, null);
  assert.equal(cleanBiodataInput({ date_of_birth: "2090-01-01" }).date_of_birth, null);
  assert.equal(cleanBiodataInput({ date_of_birth: "12/04/1994" }).date_of_birth, null);
  assert.equal(cleanBiodataInput({ date_of_birth: "1994-04-12" }).date_of_birth, "1994-04-12");
});

test("only the four known identification types are accepted", () => {
  assert.equal(cleanBiodataInput({ id_type: "nin" }).id_type, "nin");
  assert.equal(cleanBiodataInput({ id_type: "passport" }).id_type, "passport");
  assert.equal(cleanBiodataInput({ id_type: "something_else" }).id_type, null);
});

test("the cleaner never returns bank fields", () => {
  // Confirming an account is a separate, deliberate act. If autosave could
  // carry bank fields, a draft save would quietly set a salary account.
  const cleaned = cleanBiodataInput({
    bank_name: "GTB", bank_account_number: "0123456789", bank_account_name: "Someone", status: "submitted",
  });
  assert.ok(!("bank_name" in cleaned));
  assert.ok(!("bank_account_number" in cleaned));
  assert.ok(!("status" in cleaned));
});

test("lists are bounded, so one request cannot store a thousand entries", () => {
  const many = Array.from({ length: 50 }, (_, index) => ({ substance: `s${index}`, trigger: "t", reaction: "r" }));
  assert.ok(cleanBiodataInput({ allergies: many }).allergies.length <= 12);
  assert.ok(cleanBiodataInput({ referees: many.map(() => ({ name: "n" })) }).referees.length <= 4);
});

test("a reader without finance access sees only the last four digits", () => {
  const record = { ...complete(), bank_account_number: "0123456789" };
  const masked = withoutBankAccess(record);
  assert.equal(masked.bank_account_number, "******6789");
  assert.ok(!masked.bank_account_number.includes("0123"));
});

test("masking an absent account does not invent one", () => {
  assert.equal(withoutBankAccess({ ...complete(), bank_account_number: null }).bank_account_number, null);
});
