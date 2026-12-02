import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

/**
 * Reading a company's own site for the addresses it publishes.
 *
 * Search engines were the way this worked and they are a poor one: they
 * answer an honestly named request with very little, the APIs that would
 * answer properly allow a hundred queries a day, and either way the answer is
 * somebody's index of the site rather than the site. The URL Google holds for
 * SunCoke's contact page returns 404; the page itself is three links from
 * their homepage.
 */

const root = process.cwd();
const source = readFileSync(path.join(root, "src/lib/site-email-crawl.ts"), "utf8");
const hunt = readFileSync(path.join(root, "src/lib/prospect-email-hunt.ts"), "utf8");

/** The decoder, rebuilt here so the test proves the scheme and not the import. */
function decodeCloudflare(hex) {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let index = 2; index < hex.length; index += 2) {
    out += String.fromCharCode(parseInt(hex.slice(index, index + 2), 16) ^ key);
  }
  return out;
}

test("Cloudflare's email protection is decoded", () => {
  // Taken from SunCoke's live contact page. Their whole contact section is
  // written this way, which is why crawling thirty of their pages found
  // nothing at all until this was handled.
  assert.equal(
    decodeCloudflare("662f0810031512091414030a07120f0908152615130805090d034805090b").toLowerCase(),
    "investorrelations@suncoke.com",
  );
  assert.match(source, /function decodeCloudflareEmail/);
  assert.match(source, /data-cfemail/);
  // The slashes are escaped in the pattern as it is written in the source.
  assert.match(source, /cdn-cgi/);
  assert.match(source, /email-protection/);
});

test("robots.txt is read and obeyed", () => {
  // A crawler that ignores it is the reason sites start blocking crawlers.
  assert.match(source, /function readRobots/);
  assert.match(source, /robots\.txt/);
  assert.match(source, /function blockedByRobots/);
  assert.match(source, /disallowed \+= 1/);
  // Only the groups that apply to us, which is what the standard says.
  assert.match(source, /applies = value === "\*" \|\| \/cdsspace\/i\.test\(value\)/);
});

test("the crawl is bounded by pages and by a clock", () => {
  assert.match(source, /visited\.length >= maxPages/);
  assert.match(source, /Date\.now\(\) > deadline/);
  assert.match(source, /stopped: "complete" \| "page_limit" \| "time_limit"/);
  // And the ceiling cannot be raised without limit by a caller.
  assert.match(source, /Math\.min\(Math\.max\(input\.maxPages \?\? 25, 1\), 80\)/);
});

test("a keyword anywhere in a path segment counts as a contact page", () => {
  // SunCoke publish theirs at /en/about-us/contact/corporate-contact. A
  // pattern anchored to a slash reads that as an ordinary page and never
  // reaches it.
  const priority = /(^|[/\-_])(contact|contacts|about|team|people|leadership|management|staff|directors|board|impressum|support|help|customer[-_]?service|customer[-_]?care|careers?|jobs|vacancies|recruit|press|media|newsroom|investor|investors|enquir\w*|sales|offices?|locations?|branches|reach[-_]?us|get[-_]?in[-_]?touch)([/\-_.]|$)/i;
  for (const url of ["/en/about-us/corporate-contact", "/contact", "/get-in-touch", "/en/investor-relations", "/careers"]) {
    assert.ok(priority.test(url), `${url} should be visited early`);
  }
  for (const url of ["/news/2026/a-story", "/products/coke"]) {
    assert.ok(!priority.test(url), `${url} is not a contact page`);
  }
});

test("a word containing the letters at is not an address", () => {
  // The first attempt accepted a bare "at" and turned translation.css into
  // transl@ion.css, filling the results with sixty of them.
  const BRACKETED = /([a-z0-9][a-z0-9._%+-]{0,63})(?:\s*[[({]\s*(?:at|@)\s*[\])}]\s*)([a-z0-9][a-z0-9-]{0,62})(?:(?:\s*[[({]\s*(?:dot|\.)\s*[\])}]\s*)|\.)([a-z]{2,24})/i;
  const SPACED = /([a-z0-9][a-z0-9._%+-]{0,63})(?:\s+at\s+)([a-z0-9][a-z0-9-]{0,62})(?:\s+dot\s+)([a-z]{2,24})/i;
  const reads = (value) => BRACKETED.test(value) || SPACED.test(value);
  for (const real of ["sales [at] acme [dot] com", "info (at) acme (dot) co", "hello at acme dot com", "sales[at]acme.com"]) {
    assert.ok(reads(real), `${real} is an address written to defeat a scraper`);
  }
  for (const noise of ["translation.css", "module-stats.css", "report-and-presentation.css", "corporation.since", "what is that about"]) {
    assert.ok(!reads(noise), `${noise} is a word, not an address`);
  }
});

test("subdomains of the same company are followed", () => {
  // cmt.suncoke.com and phoenix.suncoke.com each publish a different address.
  assert.match(source, /function baseDomain/);
  assert.match(source, /includeSubdomains/);
  // And a two-part public suffix is not mistaken for the company.
  assert.match(source, /co\|com\|net\|org\|gov\|edu\|ac\|or\|ne/);
});

test("the hunt crawls the site before it asks anybody else", () => {
  assert.match(hunt, /crawlSiteForEmails/);
  assert.ok(
    hunt.indexOf("crawlSiteForEmails") < hunt.indexOf("const angles = searchAngles"),
    "their own site should be read before the open web",
  );
});

test("a site-administration mailbox is not a business contact", () => {
  const infra = readFileSync(path.join(root, "src/lib/email-infrastructure.ts"), "utf8");
  assert.match(infra, /"webmaster"/);
  assert.match(infra, /"root"/);
});
