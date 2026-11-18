import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Letting someone stop hearing from us.
 *
 * The risk is not that the button fails to work. It is a link that
 * unsubscribes the wrong address, or one that any passer-by can use to
 * silence our mail to a company they do not own.
 */

process.env.EMAIL_UNSUBSCRIBE_SECRET = "test-secret-for-unsubscribe-links";

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-unsubscribe-"));
const bundle = path.join(work, "unsubscribe.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/unsubscribe-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  external: ["sharp", "pg"],
  logLevel: "silent",
});

const {
  normalizeEmail, unsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl,
  unsubscribeFooterHtml, unsubscribeHeaders,
} = await import(pathToFileURL(bundle).href);

test("a link only ever unsubscribes the address it was signed for", () => {
  // Without this, anyone holding one valid link could unsubscribe any address
  // by editing the query string, and silence our mail to a whole company.
  const mine = "buyer@acme.com";
  const theirs = "someone.else@acme.com";
  assert.equal(verifyUnsubscribeToken(mine, unsubscribeToken(mine)), true);
  assert.equal(verifyUnsubscribeToken(theirs, unsubscribeToken(mine)), false);
});

test("a tampered or empty token is refused", () => {
  const email = "buyer@acme.com";
  const good = unsubscribeToken(email);
  assert.equal(verifyUnsubscribeToken(email, ""), false);
  assert.equal(verifyUnsubscribeToken(email, `${good.slice(0, -1)}0`), false);
  assert.equal(verifyUnsubscribeToken(email, `${good}extra`), false);
});

test("the address is matched however it was typed", () => {
  // A list holds "Buyer@Acme.com " and the link carries "buyer@acme.com".
  const token = unsubscribeToken("buyer@acme.com");
  assert.equal(verifyUnsubscribeToken(normalizeEmail("  Buyer@Acme.COM "), token), true);
});

test("every marketing email carries a working way out", () => {
  const email = "buyer@acme.com";
  const url = unsubscribeUrl(email);
  assert.match(url, /\/api\/unsubscribe\?email=/);
  assert.ok(url.includes(encodeURIComponent(email)), "the link does not name the address");
  assert.ok(unsubscribeFooterHtml(email).includes(url), "the footer does not carry the link");
});

test("the inbox is given its own unsubscribe button", () => {
  // Gmail and Outlook show a native button when these headers are present,
  // and one-click is what keeps a report-as-spam from being the easier path.
  const headers = unsubscribeHeaders("buyer@acme.com");
  assert.match(headers["List-Unsubscribe"], /^<https:\/\/|^<http:\/\//);
  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});
