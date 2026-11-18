import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Finding addresses at a company whose mail server confirms nothing.
 *
 * Google Workspace and Microsoft 365 accept every address at the door, and
 * most of the companies on this list are on one of them. The SMTP check that
 * works elsewhere is silent there, so the answer has to come from the shape
 * the company's own addresses take.
 *
 * The danger is a format read off the wrong evidence: info@ proves nothing
 * about how people's addresses are built, and matching a name we only guessed
 * at would be circular.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-email-pattern-"));
const bundle = path.join(work, "pattern.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/email-pattern-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

const { learnPattern, localPartFor, splitName, providerNote, buildCandidates } = await import(pathToFileURL(bundle).href);

test("the company's format is read off a real address belonging to a person", () => {
  const learned = learnPattern({
    domain: "acme.com",
    knownAddresses: ["ada.obi@acme.com"],
    people: [{ fullName: "Ada Obi" }],
  });
  assert.equal(learned?.format, "first.last");
  assert.equal(learned?.evidence, "ada.obi@acme.com");
  assert.equal(learned?.person, "Ada Obi");
});

test("a shared mailbox never counts as evidence of a format", () => {
  // info@ and sales@ say nothing about how people's addresses are built, and
  // treating them as proof would produce a format for every company on earth.
  const learned = learnPattern({
    domain: "acme.com",
    knownAddresses: ["info@acme.com", "sales@acme.com", "careers@acme.com"],
    people: [{ fullName: "Ada Obi" }],
  });
  assert.equal(learned, null);
});

test("an address at another domain is not evidence about this one", () => {
  const learned = learnPattern({
    domain: "acme.com",
    knownAddresses: ["ada.obi@othercompany.com"],
    people: [{ fullName: "Ada Obi" }],
  });
  assert.equal(learned, null);
});

test("each format is recognised from its own evidence", () => {
  const cases = [
    ["ada.obi@acme.com", "first.last"],
    ["adaobi@acme.com", "firstlast"],
    ["aobi@acme.com", "flast"],
    ["a.obi@acme.com", "f.last"],
    ["ada_obi@acme.com", "first_last"],
    ["obi.ada@acme.com", "last.first"],
  ];
  for (const [address, expected] of cases) {
    const learned = learnPattern({ domain: "acme.com", knownAddresses: [address], people: [{ fullName: "Ada Obi" }] });
    assert.equal(learned?.format, expected, `${address} should read as ${expected}`);
  }
});

test("once the format is known, everyone else is built in it", () => {
  // This is the whole answer on a domain that confirms nothing: one address
  // per person, each with a reason, instead of nine shapes of every name.
  const learned = learnPattern({
    domain: "acme.com",
    knownAddresses: ["ada.obi@acme.com"],
    people: [{ fullName: "Ada Obi" }],
  });
  const parts = splitName("Tunde Bello");
  assert.equal(`${localPartFor(learned.format, parts.first, parts.last)}@acme.com`, "tunde.bello@acme.com");
});

test("the house format is offered before any other shape of a name", () => {
  const rows = buildCandidates({
    domain: "acme.com",
    people: [{ fullName: "Tunde Bello", jobTitle: "Finance Director" }],
    housePattern: { format: "flast", evidence: "aobi@acme.com", person: "Ada Obi" },
  });
  assert.equal(rows[0].email, "tbello@acme.com");
  assert.equal(rows[0].matchesHouseStyle, true);
  // And it says where the format came from, so a person can check it.
  assert.match(rows[0].basis, /aobi@acme\.com is Ada Obi/);
});

test("a provider that accepts everything is named, not hidden", () => {
  // If nothing can be confirmed, the person reading the result has to know
  // why, or they will think the search failed.
  assert.match(providerNote("aspmx.l.google.com"), /Google Workspace/);
  assert.match(providerNote("acme-com.mail.protection.outlook.com"), /Microsoft 365/);
  assert.match(providerNote("aspmx.l.google.com"), /accepts every address/);
  // An ordinary mail server gets no such note.
  assert.equal(providerNote("mail.acme.com"), "");
});
