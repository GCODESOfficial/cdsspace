import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Whose address is it.
 *
 * The finder searched the open web and kept every address it read, so a
 * company's result carried whoever else happened to appear on the pages the
 * search reached. In the case that exposed it, a proposal for Yesway offered
 * osmani.tele1985@gmail.com, read off a WordPress author listing on an
 * unrelated dental site, under the heading "published on their own pages".
 * The same address came up for company after company, because that kind of
 * page ranks for a great many of these searches.
 *
 * The rule now: an address found on a page the company does not own counts
 * only if it is on the company's own domain. Anything else belongs to whoever
 * else is on that page.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-email-hunt-"));
const bundle = path.join(work, "hunt.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/email-hunt-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: {
    "@/lib/sales-growth-research": path.join(root, "tests/fixtures/email-hunt-web-stub.ts"),
    "@": path.join(root, "src"),
    "server-only": path.join(root, "scripts/server-only-stub.js"),
  },
  // The enrichment graph drags in pg, sharp and their CommonJS requires, none
  // of which this exercises. Leaving every installed package as a real import
  // keeps our own modules bundled and lets Node load the rest normally.
  packages: "external",
  logLevel: "silent",
});

// The enrichment module graph opens a database pool at load. Nothing here
// runs a query, so a placeholder address satisfies the check without pointing
// at anything real.
const PLACEHOLDER_DB = "postgres://unused:unused@127.0.0.1:1/unused";
process.env.GLASHDB_DIRECT_URL ||= PLACEHOLDER_DB;
process.env.GLASHDB_DATABASE_URL ||= PLACEHOLDER_DB;

const { huntCompanyEmails } = await import(pathToFileURL(bundle).href);

const run = () => huntCompanyEmails({
  companyName: "Yesway, Inc",
  domain: "yesway.com",
  website: "https://yesway.com/",
  country: null,
});

test("a stranger's address on an unrelated page is not offered", async () => {
  const report = await run();
  const found = report.emails.map((entry) => entry.email);
  assert.ok(!found.includes("osmani.tele1985@gmail.com"),
    `this is the address that kept appearing for every company: ${found.join(", ")}`);
});

test("the company's own contact page is still read, free mailbox and all", async () => {
  // The fix must not cost us the addresses that matter. A smaller company
  // publishing a gmail on its own contact page is exactly the case worth
  // keeping.
  const report = await run();
  const found = report.emails.map((entry) => entry.email);
  assert.ok(found.includes("rewards@yesway.com"));
  assert.ok(found.includes("storehelp2019@gmail.com"));
});

test("an on-domain address is still taken from a third-party page", async () => {
  // A directory or a news article listing info@theircompany.com is real
  // evidence: the domain ties it to the company whoever published the page.
  const report = await run();
  const entry = report.emails.find((item) => item.email === "info@yesway.com");
  assert.ok(entry, "an address on the company's own domain should survive");
  assert.equal(entry.on_domain, true);
  assert.match(entry.source_url, /veradentalprostheses/);
});

test("every address returned is either on the domain or off their own site", async () => {
  // The invariant, rather than the three cases above: nothing else can get in.
  const report = await run();
  for (const entry of report.emails) {
    const ownSite = /(^|\/\/)(www\.)?yesway\.com\//.test(entry.source_url);
    assert.ok(entry.on_domain || ownSite,
      `${entry.email} came from ${entry.source_url}, which is neither their domain nor their site`);
  }
});
