import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Reading the contact box a company fills in on its social profiles.
 *
 * Yesway publishes rewards@yesway.com on its website and
 * customerservice@yesway.com on its Facebook page, and the search only ever
 * saw the first. The page was never unreachable: Facebook ships the contact
 * panel in its logged-out HTML but writes the address inside embedded JSON as
 * "customerservice@yesway.com", so no email pattern we had could match
 * it. Decoding those escapes is the whole fix, and the first test here is that
 * exact string taken from the real page.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-social-contact-"));
const bundle = path.join(work, "social.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/social-contact-pages.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

const { contactUrlFor, platformFor, decodeEmbeddedEscapes, isLinkedInProfile } =
  await import(pathToFileURL(bundle).href);

test("the escaped address, exactly as Facebook ships it", () => {
  // Copied from the real page. Before this, every pattern looked past it.
  const shipped = '"color_ranges":[],"text":"customerservice\\u0040yesway.com"},"field_type":"profile_email"';
  assert.match(decodeEmbeddedEscapes(shipped), /customerservice@yesway\.com/);
});

test("escaped slashes in embedded urls are decoded too", () => {
  assert.equal(decodeEmbeddedEscapes('"https:\\/\\/yesway.com\\/contact"'), '"https://yesway.com/contact"');
});

test("decoding never injects control characters", () => {
  // A decoded newline or null would split text that is about to be scanned.
  const decoded = decodeEmbeddedEscapes('a\\u0000b\\u000Ac\\u0041');
  assert.ok(!decoded.includes("\u0000"));
  assert.ok(!decoded.includes("\n"));
  assert.ok(decoded.includes("A"));
});

test("each platform's profile leads to the page that carries contact details", () => {
  assert.equal(contactUrlFor("https://www.facebook.com/YeswayStores/").url, "https://www.facebook.com/YeswayStores/about");
  assert.equal(contactUrlFor("https://www.youtube.com/@yesway").url, "https://www.youtube.com/@yesway/about");
  assert.equal(contactUrlFor("https://x.com/yeswaystores").url, "https://x.com/yeswaystores");
});

test("tracking parameters are stripped rather than followed", () => {
  assert.equal(
    contactUrlFor("https://www.facebook.com/YeswayStores/?ref=page_internal&fbclid=abc").url,
    "https://www.facebook.com/YeswayStores/about",
  );
});

test("a link on a platform that is not a company's profile is refused", () => {
  // These appear in a company's own footer as share buttons. Following one
  // reads somebody else's page under this company's name.
  for (const url of [
    "https://www.facebook.com/sharer/sharer.php?u=https://yesway.com",
    "https://www.facebook.com/photo/?fbid=123",
    "https://www.facebook.com/groups/somegroup",
    "https://x.com/intent/tweet?text=hi",
    "https://www.facebook.com/",
  ]) {
    assert.equal(contactUrlFor(url), null, `${url} must not be read as a profile`);
  }
});

test("LinkedIn is named as unreadable rather than silently skipped", () => {
  // Saying nothing reads as "they have no LinkedIn", which is a different and
  // wrong answer. It is a company page, and it is refused without a session.
  assert.equal(isLinkedInProfile("https://www.linkedin.com/company/yesway/"), true);
  assert.equal(isLinkedInProfile("https://www.linkedin.com/in/someone"), true);
  assert.equal(isLinkedInProfile("https://www.linkedin.com/feed/update/123"), false);
  assert.equal(contactUrlFor("https://www.linkedin.com/company/yesway/"), null);
});

test("an ordinary website is not mistaken for a social profile", () => {
  assert.equal(platformFor("https://yesway.com/contact/"), null);
  assert.equal(contactUrlFor("https://yesway.com/contact/"), null);
  // And a lookalike hostname is not Facebook.
  assert.equal(platformFor("https://notfacebook.com/page"), null);
});

test("malformed input is refused without throwing", () => {
  for (const value of ["", "not a url", "javascript:alert(1)", "//facebook.com/x"]) {
    assert.equal(contactUrlFor(value), null);
  }
});
