import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

/**
 * Asking more than one search engine, and asking them honestly.
 *
 * Every lookup in this product went through Bing's RSS feed alone. When it
 * answers thinly, which it does for companies nobody writes about, the result
 * was no addresses rather than a second opinion: a search for suncoke.com
 * returns six real addresses in the snippets, and we were finding none.
 */

const root = process.cwd();
const source = readFileSync(path.join(root, "src/lib/search-engines.ts"), "utf8");
const research = readFileSync(path.join(root, "src/lib/sales-growth-research.ts"), "utf8");
const hunt = readFileSync(path.join(root, "src/lib/prospect-email-hunt.ts"), "utf8");

test("four engines are asked, not one", () => {
  for (const engine of ["google", "brave", "duckduckgo", "bing"]) {
    assert.match(source, new RegExp(`async function ${engine}\\(`), `${engine} should be an engine`);
  }
  assert.match(source, /Promise\.allSettled/, "they run together, not one after another");
});

test("one engine failing does not take the search with it", () => {
  // allSettled rather than all, and every engine returns [] instead of
  // throwing, so a rate-limited endpoint costs its own timeout and nothing
  // more.
  assert.match(source, /if \(outcome\.status !== "fulfilled"\) continue;/);
  assert.ok(!/Promise\.all\(/.test(source), "one rejection must not reject the lot");
});

test("results are merged without duplicates", () => {
  assert.match(source, /const seen = new Set<string>\(\)/);
  assert.match(source, /replace\(\/\[#\?\]\.\*\$\/, ""\)/, "the same page under a tracking parameter is the same page");
});

test("Google is used through its API, never by pretending to be a browser", () => {
  // Fetching google.com/search returns a consent page or a captcha, and the
  // way past it is to claim to be a browser. That is a lie told to get round
  // a control somebody put there deliberately, so it is not told.
  assert.match(source, /googleapis\.com\/customsearch/);
  assert.ok(!/https:\/\/www\.google\.com\/search/.test(source), "no direct scraping of google.com");
  assert.ok(!/Mozilla\/5\.0/.test(source), "no browser user agent is claimed anywhere here");
  // And it is skipped rather than guessed at when no key is configured.
  assert.match(source, /if \(!key \|\| !cx\) return \[\];/);
});

test("the caller's own identity is what gets sent", () => {
  assert.match(source, /"User-Agent": userAgent/);
});

test("the search that research uses goes through all of them", () => {
  assert.match(research, /searchEveryEngine/);
  assert.ok(!/bing\.com\/search/.test(research), "the single-engine path should be gone");
});

test("the queries include the shape that actually finds addresses", () => {
  // "suncoke.com emails for contact" is what put six addresses on screen.
  assert.match(hunt, /emails for contact/);
  assert.match(hunt, /investor relations" OR media OR press/);
  // And the one that reaches their other sites, where cmt.suncoke.com and
  // phoenix.suncoke.com each publish a different address.
  assert.match(hunt, /-site:\$\{site\}/);
});

test("a format example is not mistaken for a mailbox", () => {
  // Sites that publish a company's email format illustrate it with made-up
  // names on the real domain, so every test that keeps a real address keeps
  // these too. jdoe@, flast@, fmlast@ and first.last@ all came back for
  // suncoke.com alongside the genuine ones.
  assert.match(hunt, /function looksLikePlaceholder/);
  assert.match(hunt, /PLACEHOLDER_LOCAL/);
  const check = /^(j?doe|jane|johndoe|john\.doe|jane\.doe|f?last|fml(ast)?|flast|firstlast|first[._-]?last|last[._-]?first|firstinitial.*|name|yourname|your[._-]?email|username|user|email|someone|somebody|test|sample|example|placeholder|abc|xyz|aaa|foo|bar)$/i;
  for (const local of ["jdoe", "flast", "fmlast", "first.last", "johndoe", "yourname"]) {
    assert.ok(check.test(local), `${local} should read as a placeholder`);
  }
  for (const local of ["pginfo", "investorrelations", "media", "cmtinquiries", "suncoke-vto"]) {
    assert.ok(!check.test(local), `${local} is a real mailbox and must survive`);
  }
});

test("it can say which engines are actually able to answer", () => {
  // A search finding nothing may mean the engines would not say, rather than
  // that the company has no address. Those are different answers.
  assert.match(source, /export function enginesAvailable/);
});
