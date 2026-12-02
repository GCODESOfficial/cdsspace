import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

/**
 * The three holes that put a realty trust's proposal in a university's
 * admissions inbox.
 *
 * Nine proposals went out; six reached another organisation. None of it was
 * a mail problem. A company was matched to somebody else's website on name
 * resemblance alone, an address was then correctly found at that website,
 * and nothing between there and the send compared the two.
 *
 * These are source-level checks rather than live ones because the live path
 * reaches real websites and sends real email. What they pin is that each
 * guard exists and refuses the exact case that got through.
 */

const root = process.cwd();
const discovery = readFileSync(path.join(root, "src/lib/prospect-domain-discovery.ts"), "utf8");
const dispatch = readFileSync(path.join(root, "src/lib/agents/dispatch.ts"), "utf8");
const researchPass = readFileSync(path.join(root, "src/lib/prospect-research-pass.ts"), "utf8");

test("a searched domain is not accepted until its page names the company", () => {
  // This is the hole franklin.edu came through: the search path checked that
  // the name resembled the domain and stopped there.
  assert.match(discovery, /for \(const hit of shortlist/);
  assert.match(discovery, /await pageNamesCompany\(`https:\/\/\$\{hit\.domain\}`, companyName\)/);
});

test("a university's domain is refused for a company that is not one", () => {
  assert.match(discovery, /INSTITUTION_TLD/);
  assert.match(discovery, /function institutionMismatch/);
  // And it is applied as a final gate, so no route can get around it.
  assert.match(discovery, /if \(found && institutionMismatch\(found\.domain, input\.companyName\)\) return null;/);
});

test("the leading-word shortcut is limited to names that are one word", () => {
  // Honeywell International really does trade at honeywell.com. Franklin BSP
  // Realty Trust does not trade at franklin.anything, and the difference is
  // how much of the name the first word is.
  assert.match(discovery, /function leadWordIdentifies/);
  assert.match(discovery, /leadWordIdentifies\(companyName\)/);
  assert.match(discovery, /DESCRIPTIVE_WORD/);
});

test("dispatch refuses an address that is not at the company's own website", () => {
  assert.match(dispatch, /function recipientDomainMismatch/);
  assert.match(dispatch, /is not their website/);
  // Checked before the hour is worked out, so a bad address costs nothing.
  assert.ok(
    dispatch.indexOf("recipientDomainMismatch(candidate)") < dispatch.indexOf("const clock = clockFor(candidate)"),
    "the recipient should be checked before the timing work",
  );
});

test("dispatch refuses a filename and an administrative mailbox", () => {
  assert.match(dispatch, /is not an email address/);
  assert.match(dispatch, /isInfrastructureMailbox\(email\)/);
  assert.match(dispatch, /administers a domain rather than answering/);
});

test("contact addresses are filtered on the way into the table", () => {
  // This table held 147 of them, including a registrar's namehost mailbox and
  // an image filename, and the checklist picks from it.
  assert.match(researchPass, /function contactEmail/);
  assert.match(researchPass, /png\|jpe\?g\|gif\|svg\|webp/);
  assert.match(researchPass, /isInfrastructureMailbox\(email\)/);
  assert.match(researchPass, /const email = contactEmail\(contact\.email\)/);
});

test("the guard's own logic, on the addresses that actually went out", () => {
  // Rebuilt here from the same rule so the cases are visible rather than
  // only asserted about in the abstract.
  const hostOf = (value) => {
    const raw = String(value || "").includes("@") ? String(value).split("@")[1] : String(value || "");
    return raw.replace(/^www\./, "").toLowerCase();
  };
  const matches = (email, site) => {
    const mail = hostOf(email);
    const host = hostOf(site);
    if (!host) return true;
    return mail === host || mail.endsWith(`.${host}`) || host.endsWith(`.${mail}`);
  };

  // What was sent, and should not have been.
  assert.equal(matches("admissions@franklin.edu", "cytokinetics.com"), false);
  assert.equal(matches("namehost@worldnic.com", "suncoke.com"), false);
  assert.equal(matches("azuredns-hostmaster@microsoft.com", "pricesmart.com"), false);
  assert.equal(matches("root@box5326.bluehost.com", "bestest.us"), false);
  // And what should still go.
  assert.equal(matches("info@veralto.com", "veralto.com"), true);
  assert.equal(matches("pr@onelineage.com", "onelineage.com"), true);
  assert.equal(matches("info@sraco.com.sa", "sraco.com.sa"), true);
  // A subdomain of their own site is still theirs.
  assert.equal(matches("hello@mail.acme.com", "acme.com"), true);
});

test("a queued send is checked against the proposal before it goes", () => {
  // The payload is a snapshot taken when the send was queued, and a queue is
  // a gap in which the world changes. Two sends sat in it addressed to a
  // hosting root account and a privacy mailbox after both had been cleared
  // from their proposals and the agent that queued them switched off.
  // Nothing looked at the proposal again on the way out.
  const schedule = readFileSync(path.join(root, "src/lib/proposal-schedule.ts"), "utf8");
  assert.match(schedule, /the proposal no longer names this recipient/i);
  assert.match(schedule, /select recipient_email from public\.deal_proposals/);
  // And it must happen before the send, not after.
  assert.ok(
    schedule.indexOf("select recipient_email from public.deal_proposals") < schedule.indexOf("const result = await sendProposalNow"),
    "the recipient has to be confirmed before the mail is handed over",
  );
});
