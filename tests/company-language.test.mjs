import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * The language a company does business in.
 *
 * A proposal in English to a company that works in Portuguese is read by
 * whoever in the building has the best English rather than by the person it
 * was written for. The translation machinery was already there and waited for
 * the reader to choose, which only ever helped the readers who noticed the
 * control.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-lang-"));
const bundle = path.join(work, "lang.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/company-language.ts")],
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

const { languageFromMarkup, languageFromCountry, detectCompanyLanguage } = await import(pathToFileURL(bundle).href);
const send = readFileSync(path.join(root, "src/lib/proposal-send.ts"), "utf8");

test("what the site declares is read, region and all", () => {
  assert.equal(languageFromMarkup('<html lang="pt-BR">'), "pt");
  assert.equal(languageFromMarkup('<html dir="rtl" lang="ar">'), "ar");
  assert.equal(languageFromMarkup("<html lang='de-AT' class='x'>"), "de");
  assert.equal(languageFromMarkup('<html lang="en-GB">'), "en");
});

test("a declared language we cannot write in counts as nothing", () => {
  // normalizeLang answers "en" for anything unknown, and treating Japanese as
  // English would send a confident English proposal on false evidence.
  assert.equal(languageFromMarkup('<html lang="ja">'), null);
  assert.equal(languageFromMarkup("<html>"), null);
  assert.equal(languageFromMarkup(""), null);
});

test("a country is weaker evidence but still evidence", () => {
  assert.equal(languageFromCountry("Brazil"), "pt");
  assert.equal(languageFromCountry("brazil"), "pt");
  assert.equal(languageFromCountry("Saudi Arabia"), "ar");
  assert.equal(languageFromCountry("United States"), null);
  assert.equal(languageFromCountry("Nigeria"), null);
  assert.equal(languageFromCountry(""), null);
});

test("with nothing known it is English, and says so", async () => {
  // A proposal nobody can read is worse than one in the wrong second
  // language, so the fallback is the language we are sure of.
  const found = await detectCompanyLanguage({ website: null, country: "Atlantis" });
  assert.equal(found.code, "en");
  assert.equal(found.basis, "nothing known");
});

test("the country is used only when the site said nothing", async () => {
  const found = await detectCompanyLanguage({ website: null, country: "Portugal" });
  assert.equal(found.code, "pt");
  assert.equal(found.basis, "their country");
  assert.match(found.evidence, /Portuguese/);
});

test("the link carries the language, so the page opens in it", () => {
  assert.match(send, /\?lang=\$\{language\}/);
  // English keeps a clean link rather than an explicit lang=en.
  assert.match(send, /language === "en"\s*\n\s*\? `\$\{siteUrl\(\)\}\/proposal\//);
});

test("the attachment is translated too, not just the page", () => {
  // A translated page beside an English attachment reads as though the
  // translation was an afterthought, which it would be.
  assert.match(send, /translateDeck\(deck, language\)/);
  assert.match(send, /A translated page beside an\n {4}\/\/ English attachment is worse/);
});

test("the language used is written onto the proposal", () => {
  // So a document sent in Portuguese still says so after somebody corrects
  // the company record.
  assert.match(send, /language_code=\$6/);
});

test("a failed translation falls back to the original rather than failing the send", () => {
  assert.match(send, /\.catch\(\(\) => deck\)/);
});
