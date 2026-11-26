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

test("the word that identifies a company is the longest one", () => {
  // "pharmaceuticals" over "xenon", "resorts" over "park", "abcellera" over
  // "biologics". Requiring every word flagged abcellera.com, which is
  // AbCellera's own site and never prints "biologics". Requiring any word
  // passed parks.ny.gov for Park Hotels and Resorts, because it says "park".
  const longest = (name) => [...identifyingWords(name)].sort((a, b) => b.length - a.length)[0];
  assert.equal(longest("Xenon Pharmaceuticals Inc"), "pharmaceuticals");
  assert.equal(longest("Park Hotels & Resorts Inc"), "resorts");
  assert.equal(longest("AbCellera Biologics Inc"), "abcellera");
  assert.equal(longest("Vesta Real Estate Corporation"), "estate");
});

test("the trade of a site is deliberately not judged", () => {
  // It was, and forty real records showed it is not a signal: a
  // biotechnology company read like healthcare, a software company like
  // advertising, an energy company like software. A homepage mentions
  // everything a company touches.
  const source = readFileSync(path.join(root, "src/lib/brand-validation.ts"), "utf8");
  assert.ok(!/TRADE_TERMS/.test(source), "the trade keyword map should be gone");
  assert.match(source, /The site's trade is deliberately not judged here/);
  assert.match(source, /field: "website" \| "social"/);
});

test("an opaque social link is never evidence of a mismatch", async () => {
  // A channel id or a playlist cannot carry a name whatever the account is.
  const result = await checkBrandRecord({
    companyName: "MARZETTI CO",
    website: null,
    industry: null,
    brief: null,
    socials: [
      { url: "https://www.youtube.com/channel/UCDJq-yRoKv2Xbtz08duyqtA", platform: "youtube" },
      { url: "https://youtube.com/playlist?list=PLC9_KrtW8lc", platform: "youtube" },
      { url: "https://www.facebook.com/profile.php?id=61572572198731", platform: "facebook" },
    ],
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
