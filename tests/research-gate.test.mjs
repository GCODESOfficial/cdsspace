import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

/**
 * Nothing becomes a proposal before it has been researched.
 *
 * Bestest OU reached the proposals list with its own detail panel saying
 * "this company has not been researched yet". A proposal written from such a
 * record has nothing behind it: a brief that repeats what the register said,
 * a website nobody confirmed, and findings invented to fill the slides.
 */

const root = process.cwd();
const checklist = readFileSync(path.join(root, "src/lib/prospect-checklist.ts"), "utf8");
const deals = readFileSync(path.join(root, "src/app/api/admin/deals/route.ts"), "utf8");
const page = readFileSync(path.join(root, "src/app/admin/deals/proposals/page.tsx"), "utf8");

test("the checklist refuses a company that has not been researched", () => {
  assert.match(checklist, /has not been researched yet/);
  assert.match(checklist, /!storedCompany\.enriched_at \|\| storedCompany\.enrichment_status !== "enriched"/);
});

test("the test is the finish time, not the status word", () => {
  // A company re-queued because its website turned out to be somebody else's
  // keeps last month's findings, and it is the findings that get written
  // about. Checking only the status word would let it through.
  assert.match(checklist, /enriched_at rather than the status word/);
  const guard = checklist.indexOf("enriched_at || storedCompany.enrichment_status");
  const copy = checklist.indexOf("The whole write-up is copied onto the checklist");
  assert.ok(guard > 0 && guard < copy, "the guard has to come before anything is copied");
});

test("proposal generation refuses an unresearched register company", () => {
  assert.match(deals, /has not finished being researched/);
  assert.match(deals, /from public\.prospect_companies where prospect_id = \$1::uuid/);
});

test("a brief written by a person is not blocked", () => {
  // When somebody writes the brief themselves they are supplying the
  // research. The gate is for records that claim to have been researched and
  // have not.
  assert.match(deals, /A proposal typed in by hand is not caught by this/);
  assert.match(deals, /if \(!regenerateId\) \{/);
  // And rewriting an existing proposal replaces the brief by hand too.
  assert.match(deals, /Rewriting an existing proposal is also left alone/);
});

test("the proposals list carries the research state for each row", () => {
  assert.match(deals, /as research_state/);
  assert.match(deals, /when d\.prospect_id is null then 'manual'/);
  assert.match(deals, /when c\.id is null then 'manual'/);
  assert.match(deals, /c\.enriched_at is not null and c\.enrichment_status = 'enriched' then 'researched'/);
});

test("the row shows a tag so the unresearched ones can be found", () => {
  assert.match(page, /research_state === "unresearched"/);
  assert.match(page, /not researched/);
  // Only the unresearched ones, so a correct list stays quiet.
  assert.ok(!/research_state === "researched" &&/.test(page));
});

test("the state is worked out in the query, not guessed in the browser", () => {
  // The browser has no way to know whether research finished, and a flag it
  // invents would be wrong the day the rule changes.
  assert.ok(!/enrichment_status/.test(page), "the page should not reason about enrichment itself");
});
