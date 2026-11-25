import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Checking a claim before it is put in front of the company it is about.
 *
 * A proposal for Arista Networks opened by telling them their website does
 * not respond on www.arista.com. It responds, and it responded then: the
 * check ran once, got an answer it read as failure, and that answer became
 * the first sentence of a document sent to the company.
 *
 * It is the worst place in a proposal to be wrong. Every other sentence is a
 * judgement the reader might weigh. This one they can disprove in four
 * seconds, and once they have, nothing else in the document is worth their
 * time.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-claims-"));
const bundle = path.join(work, "claims.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/claim-verification.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  alias: { "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

const { checkClaimsAgainstSite, isCheckableClaim } = await import(pathToFileURL(bundle).href);

/** Both addresses serving, which is what arista.com actually does. */
const bothWork = {
  apex: { host: "arista.com", status: 200, serves: true, refusedUs: false, unreachable: false, attempts: 1, note: "" },
  www: { host: "www.arista.com", status: 200, serves: true, refusedUs: false, unreachable: false, attempts: 1, note: "" },
  wholeSiteDown: false,
  oneVariantBroken: false,
};

const ARISTA_CLAIM = "The site does not respond on www.arista.com, so some visitors see an error if they use the www. prefix.";

test("the claim that was actually sent is removed", () => {
  const [checked] = checkClaimsAgainstSite([ARISTA_CLAIM], bothWork);
  assert.equal(checked.verdict, "removed");
  assert.match(checked.reason, /Both address forms answer now/);
});

test("a judgement about brand or design is left alone", () => {
  // Deleting an argument would be censoring the proposal rather than
  // checking it. Only claims with a true answer are settled here.
  const opinions = [
    "The brand's colour use is inconsistent across the site and social profiles.",
    "The homepage leads with the product rather than the outcome a buyer wants.",
    "Their photography is stronger than their typography.",
  ];
  for (const check of checkClaimsAgainstSite(opinions, bothWork)) {
    assert.equal(check.verdict, "kept", `${check.claim} is an argument, not a claim to check`);
  }
  for (const opinion of opinions) assert.equal(isCheckableClaim(opinion), false);
});

test("being refused is not being down", () => {
  // A 403 means the site is there and does not want robots. Reading that as
  // an outage is how a working site gets described as broken.
  const refused = {
    apex: { host: "acme.com", status: 403, serves: false, refusedUs: true, unreachable: false, attempts: 3, note: "" },
    www: { host: "www.acme.com", status: 403, serves: false, refusedUs: true, unreachable: false, attempts: 3, note: "" },
    wholeSiteDown: false,
    oneVariantBroken: false,
  };
  const [checked] = checkClaimsAgainstSite(["Their website is down and visitors reach an error."], refused);
  assert.equal(checked.verdict, "removed");
  assert.match(checked.reason, /block on robots rather than an outage/);
});

test("a site that really is down keeps the claim", () => {
  // The check must not simply delete everything, or it would be useless.
  const down = {
    apex: { host: "gone.com", status: null, serves: false, refusedUs: false, unreachable: true, attempts: 3, note: "" },
    www: { host: "www.gone.com", status: null, serves: false, refusedUs: false, unreachable: true, attempts: 3, note: "" },
    wholeSiteDown: true,
    oneVariantBroken: false,
  };
  const [checked] = checkClaimsAgainstSite(["The website does not respond at all."], down);
  assert.equal(checked.verdict, "kept");
});

test("a genuinely broken www really does survive", () => {
  const halfBroken = {
    apex: { host: "acme.com", status: 200, serves: true, refusedUs: false, unreachable: false, attempts: 1, note: "" },
    www: { host: "www.acme.com", status: null, serves: false, refusedUs: false, unreachable: true, attempts: 3, note: "" },
    wholeSiteDown: false,
    oneVariantBroken: true,
  };
  const [checked] = checkClaimsAgainstSite(["The site does not respond on www.acme.com."], halfBroken);
  assert.equal(checked.verdict, "kept");
});

test("an https claim is dropped when the site served over https", () => {
  const [checked] = checkClaimsAgainstSite(["The site has no https, so browsers warn visitors."], bothWork);
  assert.equal(checked.verdict, "removed");
});

test("with nothing checked, nothing is deleted", () => {
  // A failed check is not evidence against a claim. Silence removes nothing.
  const [checked] = checkClaimsAgainstSite([ARISTA_CLAIM], null);
  assert.equal(checked.verdict, "kept");
  assert.match(checked.reason, /No site was checked/);
});
