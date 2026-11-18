import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * How a prospect is written about.
 *
 * A proposal used to open by telling a company its website was outdated, was
 * costing it customers, and that its marketing team already knew. All of it
 * was traceable to the evidence and all of it was the wrong thing to send
 * someone we want to work with. What CDS Space sells is the gain, so that is
 * what the copy argues.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-research-copy-"));
const bundle = path.join(work, "research-copy.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/research-copy-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  external: ["sharp"],
  logLevel: "silent",
});

const { readsAsAnAudit, PROPOSAL_EMAIL_RULE, PROPOSAL_VOICE, VALUE_FIRST_RULE } = await import(pathToFileURL(bundle).href);

test("copy written as a list of faults is recognised as needing a rewrite", () => {
  // This is the real text that went out on a proposal.
  const copy = {
    pain_points: [
      "Berkshire Hathaway's website is outdated and lacks mobile optimization, which could be affecting its credibility and customer engagement.",
    ],
    how_we_help: [],
    outreach_angle: "",
  };
  assert.equal(readsAsAnAudit(copy), true);
});

test("copy that already argues the gain is left alone", () => {
  // The rewrite costs a model call per company, so anything already written
  // this way has to be skipped rather than paid for again.
  const copy = {
    pain_points: [
      "Berkshire Hathaway stands to give investors a clearer first impression by extending the site to read well on a phone, which is where a growing share of its readers arrive.",
    ],
    how_we_help: ["CDS Space would extend the existing design to every screen size."],
    outreach_angle: "",
  };
  assert.equal(readsAsAnAudit(copy), false);
});

test("the voice forbids condemning what a company has built", () => {
  for (const word of ["outdated", "poor", "broken", "failing"]) {
    assert.ok(VALUE_FIRST_RULE.includes(word), `the rule never names "${word}" as something to avoid`);
  }
  assert.match(VALUE_FIRST_RULE, /Lead with the gain/);
});

test("a proposal is written from the gain, and every proposal prompt inherits that", () => {
  assert.ok(PROPOSAL_VOICE.includes(VALUE_FIRST_RULE), "the proposal voice does not carry the value-first rule");
});

test("the proposal email may ask for action but never manufactures urgency", () => {
  assert.match(PROPOSAL_EMAIL_RULE, /Close on one clear next step/);
  assert.match(PROPOSAL_EMAIL_RULE, /Never manufacture urgency/);
  assert.match(PROPOSAL_EMAIL_RULE, /no invented deadline/i);
});
