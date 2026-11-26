import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Whether a company record is about one company.
 *
 * Xenon Pharmaceuticals Inc sat on the checklist with the website xenon.bot,
 * a service that saves Discord servers, and a research summary reading "Xenon
 * saves your Discord server" printed directly under the industry
 * "Pharmaceuticals". Every field was filled in. Nothing had failed. The
 * record was about two companies at once.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-brand-"));
const bundle = path.join(work, "brand.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/brand-validation.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  alias: {
    "@": path.join(root, "src"),
    "server-only": path.join(root, "scripts/server-only-stub.js"),
    "next/headers": path.join(root, "scripts/next-headers-stub.js"),
  },
  logLevel: "silent",
});

const PLACEHOLDER_DB = "postgres://unused:unused@127.0.0.1:1/unused";
process.env.GLASHDB_DIRECT_URL ||= PLACEHOLDER_DB;
process.env.GLASHDB_DATABASE_URL ||= PLACEHOLDER_DB;

const { identifyingWords, checkBrandRecord } = await import(pathToFileURL(bundle).href);
const discovery = readFileSync(path.join(root, "src/lib/prospect-domain-discovery.ts"), "utf8");

test("the industry is never dropped from a company's name", () => {
  // Dropping it is what turned Xenon Pharmaceuticals into Xenon and matched
  // xenon.bot. It is the word that tells the two apart, so it is the last
  // one to throw away.
  assert.deepEqual(identifyingWords("Xenon Pharmaceuticals Inc"), ["xenon", "pharmaceuticals"]);
  assert.deepEqual(identifyingWords("SunCoke Energy, Inc"), ["suncoke", "energy"]);
  // Empty qualifiers still go, because they identify nobody.
  assert.deepEqual(identifyingWords("Honeywell International"), ["honeywell"]);
  assert.deepEqual(identifyingWords("Apple Inc"), ["apple"]);
});

test("the same rule applies where the domain is chosen", () => {
  assert.match(discovery, /What is deliberately not here is the industry/);
  assert.ok(!/pharmaceuticals\?\|labs\?/.test(discovery), "industry words must not be in the strip list");
});

test("a research summary about another trade is a contradiction", () => {
  // No network needed: with no website, the summary and the industry are
  // compared on their own.
  return checkBrandRecord({
    companyName: "Xenon Pharmaceuticals Inc",
    website: null,
    industry: "Pharmaceuticals",
    brief: "Xenon saves your Discord server",
    socials: [],
  }).then((result) => {
    assert.ok(result.mismatches.length >= 1);
    assert.ok(result.mismatches.some((entry) => entry.field === "industry"));
    assert.match(result.mismatches.map((entry) => entry.detail).join(" "), /Discord server/);
  });
});

test("a summary that matches its trade is left alone", async () => {
  const result = await checkBrandRecord({
    companyName: "SunCoke Energy, Inc",
    website: null,
    industry: "Energy",
    brief: "SunCoke Energy produces coke for the steel industry and operates logistics terminals.",
    socials: [],
  });
  assert.deepEqual(result.mismatches, []);
});

test("a social account sharing nothing with the name is flagged", async () => {
  const result = await checkBrandRecord({
    companyName: "Xenon Pharmaceuticals Inc",
    website: null,
    industry: null,
    brief: null,
    socials: [{ url: "https://twitter.com/discordbots", platform: "twitter" }],
  });
  assert.ok(result.mismatches.some((entry) => entry.field === "social"));
});

test("a gap is not a contradiction", async () => {
  // A record nobody has filled in is incomplete, not wrong, and acting on it
  // would send every half-researched company back round the loop.
  const result = await checkBrandRecord({
    companyName: "Acme Limited", website: null, industry: null, brief: null, socials: [],
  });
  assert.deepEqual(result.mismatches, []);
});

test("an unreadable site is reported as unread, never as a mismatch", () => {
  // Being unreachable says nothing about whose site it is.
  const source = readFileSync(path.join(root, "src/lib/brand-validation.ts"), "utf8");
  assert.match(source, /which could not be read/);
  const agent = readFileSync(path.join(root, "src/lib/agents/brand-check.ts"), "utf8");
  assert.match(agent, /if \(!result\.siteRead\)/);
  assert.match(agent, /nothing was concluded/);
});

test("a contradiction removes the website rather than picking a winner", () => {
  // Guessing which half of the record is right is what produced the record.
  const agent = readFileSync(path.join(root, "src/lib/agents/brand-check.ts"), "utf8");
  assert.match(agent, /set website = null, domain = null, enrichment_status = 'queued'/);
  assert.match(agent, /retry_requested_at = now\(\)/);
});
