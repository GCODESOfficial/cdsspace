import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * The Christmas proposal.
 *
 * Two things here are worth a test rather than a careful read. The discount
 * tiers are a commercial commitment: if one of them drifts, we have published
 * a price we did not agree to. And the artwork is addressed by slot, so a
 * renamed or missing file would not fail to compile, it would quietly render
 * a proposal with a hole where an illustration should be.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-proposal-kinds-"));
const bundle = path.join(work, "proposal-deck.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/proposal-deck.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
});

const deckLib = await import(pathToFileURL(bundle).href);
const { ART_SLOTS, PROPOSAL_ART, XMAS_DISCOUNT_TIERS, artFor, christmasDeck, emptyDeck, normalizeDeck, proposalKind } = deckLib;

test("the discount tiers are exactly the approved ones", () => {
  // Straight from the signed offer. Every number here is a promise to a client.
  assert.deepEqual(
    XMAS_DISCOUNT_TIERS.map((tier) => [tier.quantity, tier.discount]),
    [
      ["100 pieces", "25% off"],
      ["200 pieces", "26% off"],
      ["500 pieces", "27% off"],
      ["1,000 pieces", "28% off"],
      ["5,000 pieces", "29% off"],
      ["10,000 pieces", "30% off"],
    ],
  );

  // And they reach the slide the client actually reads.
  const deck = christmasDeck("Acme", "");
  assert.deepEqual(deck.payoff.items, [
    "100 pieces: 25% off",
    "200 pieces: 26% off",
    "500 pieces: 27% off",
    "1,000 pieces: 28% off",
    "5,000 pieces: 29% off",
    "10,000 pieces: 30% off",
  ]);
  assert.match(deck.payoff.intro, /30% off/);
});

test("a Christmas deck is the Christmas copy, not the standard copy", () => {
  const xmas = emptyDeck("Acme", "a gifting run", "", "xmas");
  const standard = emptyDeck("Acme", "a gifting run", "", "standard");

  assert.notEqual(xmas.cover.title, standard.cover.title);
  assert.match(xmas.cover.title, /Christmas/i);
  // The client's name still appears where it should.
  assert.match(xmas.who_we_are.body.join(" "), /Acme/);

  // An unknown kind is a standard proposal, never a half-Christmas one.
  assert.equal(proposalKind("nonsense"), "standard");
  assert.equal(proposalKind(undefined), "standard");
  assert.equal(proposalKind("xmas"), "xmas");
});

test("a half-filled Christmas deck falls back to Christmas copy", () => {
  // The failure this prevents: a Christmas proposal missing one section and
  // quietly growing a slide of standard agency copy in the middle of an offer.
  const partial = { cover: { title: "Our Christmas offer", subtitle: "", prepared_for: "Acme" } };
  const filled = normalizeDeck(partial, { brandName: "Acme", focusArea: "gifting", title: "", kind: "xmas" });
  assert.deepEqual(filled.payoff.items, christmasDeck("Acme", "").payoff.items);
  assert.match(filled.kickoff.steps[0].detail, /Customers, staff, partners/);
});

test("every artwork slot resolves to a file that is actually there", () => {
  for (const kind of ["standard", "xmas"]) {
    for (const slot of Object.keys(ART_SLOTS[kind])) {
      const key = artFor(kind, slot);
      // null is a deliberate "this page runs without a figure". undefined is a
      // slot someone forgot to map, which must still fail here.
      assert.ok(key !== undefined, `${kind}/${slot} is not mapped at all`);
      if (key === null) continue;
      const source = PROPOSAL_ART[key];
      const file = path.join(root, "public", source.src);
      assert.ok(existsSync(file), `${kind}/${slot} points at ${source.src}, which is not in /public`);

      // The art is letterboxed into its box using these numbers, so a wrong
      // one does not crash, it silently mis-frames the illustration.
      const svg = readFileSync(file, "utf8").slice(0, 4000);
      const viewBox = svg.match(/viewBox="([\d.\s-]+)"/);
      if (viewBox && !("crop" in source)) {
        const [, , w, h] = viewBox[1].trim().split(/\s+/).map(Number);
        assert.equal(Math.round(w), source.w, `${source.src} width should be ${Math.round(w)}`);
        assert.equal(Math.round(h), source.h, `${source.src} height should be ${Math.round(h)}`);
      }
    }
  }
});

test("the Christmas artwork is light enough to put on a page", () => {
  // The supplied set included two files over 6MB with rasters embedded in
  // them. Those are not usable on a slide, and this keeps one from being
  // wired in later without someone noticing.
  for (const slot of Object.keys(ART_SLOTS.xmas)) {
    const key = artFor("xmas", slot);
    if (!key) continue;
    const source = PROPOSAL_ART[key];
    const bytes = statSync(path.join(root, "public", source.src)).size;
    assert.ok(bytes < 500 * 1024, `${source.src} is ${Math.round(bytes / 1024)}KB, too heavy for a slide`);
  }
});

test("standard and Christmas decks never share artwork", () => {
  // If a slot were left unmapped, a Christmas proposal would quietly show the
  // standard illustration and nobody would see it until a client did.
  for (const slot of Object.keys(ART_SLOTS.standard)) {
    assert.notEqual(artFor("standard", slot), artFor("xmas", slot), `slot ${slot} is the same art in both kinds`);
  }
});
