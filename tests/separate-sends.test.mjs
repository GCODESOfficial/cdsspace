import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

/**
 * One message per person, each addressed only to them.
 *
 * A proposal went out with info@, press@ and humanresources@ all on the same
 * To line, so every reader saw the other two. It reads as a mailshot rather
 * than a letter, and it hands one company the names of everybody else we are
 * talking to there, which is theirs to share and not ours.
 *
 * These are source checks rather than live ones: exercising the real sender
 * means a real mail server and real messages to real addresses.
 */

const root = process.cwd();
const sender = readFileSync(path.join(root, "src/lib/email-from.ts"), "utf8");
const proposal = readFileSync(path.join(root, "src/lib/proposal-send.ts"), "utf8");

test("marketing to several people is split into separate messages", () => {
  assert.match(sender, /if \(allowed\.length > 1\) \{/);
  assert.match(sender, /for \(const \[index, address\] of allowed\.entries\(\)\)/);
  assert.match(sender, /to: address,/);
  // And it stops there rather than also sending the combined one.
  const split = sender.indexOf("if (allowed.length > 1) {");
  const ret = sender.indexOf("return;", split);
  const rebuild = sender.indexOf('marketing = { ...marketing, to: allowed.join(", ") };');
  assert.ok(ret > split && ret < rebuild, "the split must return before the joined send");
});

test("a copied-in person is copied once, not once per recipient", () => {
  // A CC exists so one person can follow the conversation. Repeating it for
  // every recipient puts the same email in their inbox three times.
  assert.match(sender, /cc: index === 0 \? input\.cc : undefined/);
  assert.match(sender, /bcc: index === 0 \? input\.bcc : undefined/);
});

test("splitting centrally also fixes the unsubscribe link", () => {
  // The footer could only ever be right for the first name on the list, so
  // everybody else was handed somebody else's unsubscribe link.
  assert.match(sender, /One recipient per message, so the link in the footer is theirs/);
});

test("the proposal sender writes to each address on its own", () => {
  assert.match(proposal, /for \(const \[index, address\] of toList\.entries\(\)\)/);
  assert.match(proposal, /to: address,/);
  assert.ok(!/to: toList\.join\(", "\)/.test(proposal), "the joined To line should be gone");
});

test("one refused address does not discard the ones that arrived", () => {
  // Three of four landing is not a failed send, and recording it as one
  // would hide the three.
  assert.match(proposal, /if \(!reached\.length\) \{/);
  assert.match(proposal, /Sent to \$\{reached\.length\} of \$\{toList\.length\}/);
});

test("only the addresses that took the message are remembered", () => {
  assert.match(proposal, /reached\.push\(address\)/);
  assert.match(proposal, /if \(proposal\.prospect_id && reached\.length\)/);
  // Written onto the company, which is where the recipient lookup reads.
  assert.match(proposal, /update public\.prospect_companies/);
  assert.match(proposal, /we wrote to them/);
});

test("an address already on file is not stored twice", () => {
  assert.match(proposal, /where not exists \(/);
  assert.match(proposal, /lower\(existing->>'email'\) = lower\(address\)/);
});
