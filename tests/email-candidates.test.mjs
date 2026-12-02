import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Guessing a company's addresses.
 *
 * The danger is not a guess that fails. It is a guess that looks found: an
 * address built from a pattern, shown next to one read off a contact page,
 * and emailed by someone who assumed both were real. So the generator must
 * never invent an address at a domain that is not the company's, and never
 * quietly produce one that cannot belong to anybody.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-email-candidates-"));
const bundle = path.join(work, "candidates.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/email-candidates.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

const { buildCandidates, usableDomain, ROLE_MAILBOXES } = await import(pathToFileURL(bundle).href);

test("every shared mailbox asked for is tried", () => {
  // The list came from the people who actually do this outreach, so a quiet
  // drop would remove a mailbox they rely on.
  for (const role of [
    "hello", "info", "contact", "enquiries", "sales", "business", "partnerships",
    "team", "admin", "office", "support", "customerservice", "marketing", "press",
    "ceo", "md", "director", "investor", "hr", "hrd", "hrdept", "recruit", "careers", "jobs",
  ]) {
    assert.ok(ROLE_MAILBOXES.includes(role), `${role} is not tried`);
  }
});

test("a free mailbox provider is never guessed at", () => {
  // info@gmail.com belongs to a stranger, and writing to it is worse than
  // finding nothing.
  for (const domain of ["gmail.com", "yahoo.com", "outlook.com", "icloud.com"]) {
    assert.equal(usableDomain(domain), "", `${domain} was treated as a company domain`);
    assert.deepEqual(buildCandidates({ domain }), []);
  }
});

test("a website address is reduced to the domain it belongs to", () => {
  assert.equal(usableDomain("https://www.Acme.com/contact?x=1"), "acme.com");
  assert.equal(usableDomain("not a domain"), "");
});

test("a named person becomes the address shapes a company actually uses", () => {
  const rows = buildCandidates({ domain: "acme.com", people: [{ fullName: "Ada Obi", jobTitle: "Director" }] });
  const built = rows.filter((row) => row.kind === "person").map((row) => row.email);
  for (const expected of ["ada.obi@acme.com", "adaobi@acme.com", "aobi@acme.com", "ada@acme.com"]) {
    assert.ok(built.includes(expected), `${expected} was not tried`);
  }
});

test("a title is not treated as a first name", () => {
  // "dr.olu.adeyemi@" is nobody's address, and every probe spent on one is a
  // probe not spent on a real shape.
  const rows = buildCandidates({ domain: "acme.com", people: [{ fullName: "Dr. Olu Adeyemi" }] });
  const built = rows.filter((row) => row.kind === "person").map((row) => row.email);
  assert.ok(built.includes("olu.adeyemi@acme.com"), "the real name shape was not tried");
  assert.ok(!built.some((email) => email.startsWith("dr.")), `a title was used as a name: ${built.join(", ")}`);
});

test("an accented name is reduced to what an address can hold", () => {
  const rows = buildCandidates({ domain: "acme.com", people: [{ fullName: "José Álvarez" }] });
  assert.ok(rows.some((row) => row.email === "jose.alvarez@acme.com"), "the name was not reduced to ASCII");
});

test("a single name is left alone rather than half guessed", () => {
  const rows = buildCandidates({ domain: "acme.com", people: [{ fullName: "Madonna" }] });
  assert.equal(rows.filter((row) => row.kind === "person").length, 0);
});

test("an address we already hold is not spent on a probe", () => {
  const rows = buildCandidates({ domain: "acme.com", known: ["info@acme.com"] });
  assert.ok(!rows.some((row) => row.email === "info@acme.com"), "a known address was queued again");
});

test("people are tried before shared mailboxes", () => {
  // A named person's address reaches someone who can decide; info@ reaches a
  // queue. The budget of probes is spent in that order.
  const rows = buildCandidates({ domain: "acme.com", people: [{ fullName: "Ada Obi" }] });
  assert.equal(rows[0].kind, "person");
});

test("every candidate says why it was tried", () => {
  const rows = buildCandidates({ domain: "acme.com", people: [{ fullName: "Ada Obi", jobTitle: "Director" }] });
  for (const row of rows) {
    assert.ok(row.basis && row.basis.length > 10, `${row.email} has no basis`);
  }
  assert.match(rows[0].basis, /Ada Obi/);
});
