import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Telling a company's contact address from the mailbox that runs its domain.
 *
 * These were stored as company contacts in bulk: namehost@worldnic.com against
 * fifty-nine companies, cloud-dns-hostmaster@google.com against fifty-six, and
 * namehost@worldnic.com had already become the send-to address on Berkshire
 * Hathaway.
 *
 * The second half of this file matters as much as the first. A loose match for
 * "registrar" or "hostmaster" throws away real companies, and the names below
 * are the ones a substring test actually destroyed when this was first
 * written.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-email-infra-"));
const bundle = path.join(work, "infra.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/email-infrastructure.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  logLevel: "silent",
});

const { isInfrastructureMailbox } = await import(pathToFileURL(bundle).href);

test("the addresses that were actually stored against dozens of companies", () => {
  for (const address of [
    "namehost@worldnic.com",
    "cloud-dns-hostmaster@google.com",
    "azuredns-hostmaster@microsoft.com",
    "rm-hostmaster@ems.att.com",
    "tech@ovh.net",
  ]) {
    assert.equal(isInfrastructureMailbox(address), true, `${address} should be refused`);
  }
});

test("an administrative mailbox on the company's own domain is still not a contact", () => {
  // hostmaster@visa.com is genuinely Visa's. It is still nobody who will read
  // a proposal.
  assert.equal(isInfrastructureMailbox("hostmaster@visa.com"), true);
  assert.equal(isInfrastructureMailbox("postmaster@acme.com"), true);
  assert.equal(isInfrastructureMailbox("abuse@acme.com"), true);
});

test("real companies a loose match destroyed", () => {
  // Every one of these was wrongly caught by the first attempt at this rule.
  for (const address of [
    "firmapost@registrar.no",
    "christian@renomme-as.no",
    "johannenome@gmail.com",
    "kristinenilsenoma@gmail.com",
    "ltn-mosjoenomegn@ltn.no",
    "hostmasters@acme.com",
    "abusegroup@acme.com",
  ]) {
    assert.equal(isInfrastructureMailbox(address), false, `${address} is a real address and must survive`);
  }
});

test("ordinary business mailboxes are untouched", () => {
  for (const address of ["info@acme.com", "rewards@yesway.com", "ada.obi@acme.com", "sales@acme.com"]) {
    assert.equal(isInfrastructureMailbox(address), false, `${address} must survive`);
  }
});

test("a registrar's own subdomain counts as the registrar", () => {
  assert.equal(isInfrastructureMailbox("support@mail.godaddy.com"), true);
  // And a company that merely ends in a similar string does not.
  assert.equal(isInfrastructureMailbox("info@notgodaddy.com"), false);
});

test("malformed input is not an address and not an error", () => {
  for (const value of ["", "   ", "nobody", "@acme.com", null, undefined]) {
    assert.equal(isInfrastructureMailbox(value), false);
  }
});
