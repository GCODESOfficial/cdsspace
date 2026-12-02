import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * The seven agents that keep the pipeline moving when nobody is at a desk.
 *
 * These run unattended, several of them reach real companies, and the whole
 * point is that nobody is watching. So the rules that stop them doing harm
 * are worth more than the rules that make them useful: a sourcing agent that
 * finds nothing is a bad week, and a proposal agent that emails the same
 * company nine times is a lost one.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-agents-"));
const bundle = path.join(work, "agents.mjs");

await build({
  entryPoints: [path.join(root, "tests/fixtures/agents-entry.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  alias: {
    "@": path.join(root, "src"),
    "server-only": path.join(root, "scripts/server-only-stub.js"),
    // Pulled in by the notification helper. Nothing here runs in a request.
    "next/headers": path.join(root, "scripts/next-headers-stub.js"),
  },
  logLevel: "silent",
});

const PLACEHOLDER_DB = "postgres://unused:unused@127.0.0.1:1/unused";
process.env.GLASHDB_DIRECT_URL ||= PLACEHOLDER_DB;
process.env.GLASHDB_DATABASE_URL ||= PLACEHOLDER_DB;

const { AGENTS, agentByKey, agentIsDue, businessDaysBetween, resolveCompanyClock, clockStatus } =
  await import(pathToFileURL(bundle).href);

test("all ten agents are registered, each one only once", () => {
  assert.equal(AGENTS.length, 10);
  const keys = AGENTS.map((agent) => agent.key);
  assert.equal(new Set(keys).size, 10);
  for (const key of [
    "prospect_sourcing", "prospect_research", "prospect_verification", "brand_validation",
    "address_confirmation", "claim_verification", "proposal_writer", "proposal_dispatch",
    "deal_closing_reminder", "client_onboarding",
  ]) {
    assert.ok(agentByKey(key), `${key} should be registered`);
  }
});

test("the chain joins up, and every handover names an agent that exists", () => {
  // A step that hands over to nothing, or to something that was renamed, is a
  // pipeline that stops silently in the middle.
  for (const agent of AGENTS) {
    if (agent.handsOverTo) {
      assert.ok(agentByKey(agent.handsOverTo), `${agent.key} hands over to ${agent.handsOverTo}, which does not exist`);
      const next = agentByKey(agent.handsOverTo);
      assert.equal(next.handsOverFrom, agent.key, `${next.key} should say it is fed by ${agent.key}`);
    }
    if (agent.handsOverFrom) {
      assert.ok(agentByKey(agent.handsOverFrom), `${agent.key} is fed by ${agent.handsOverFrom}, which does not exist`);
    }
  }
});

test("only the dispatch agent sends without being asked", () => {
  // Every other outbound agent starts off preparing, so a deploy is never
  // the reason a stranger gets an email. Dispatch is the exception on
  // purpose: it exists because nobody is coming to press send, and a
  // proposal that waits for a person has missed the hour it was timed for.
  for (const agent of AGENTS.filter((entry) => entry.reachesOutside && entry.key !== "proposal_dispatch")) {
    assert.equal(agent.defaults.autonomy, "draft", `${agent.key} must not default to sending`);
  }
  assert.equal(agentByKey("proposal_dispatch").defaults.autonomy, "act");
});

test("agents that only move our own records may act straight away", () => {
  for (const agent of AGENTS.filter((entry) => !entry.reachesOutside)) {
    assert.equal(agent.defaults.autonomy, "act", `${agent.key} does not reach outside and need not be held back`);
  }
});

test("every agent has caps, and a daily cap at least as large as a run", () => {
  for (const agent of AGENTS) {
    assert.ok(agent.defaults.perRunLimit >= 1, `${agent.key} needs a per-run cap`);
    assert.ok(agent.defaults.dailyLimit >= agent.defaults.perRunLimit,
      `${agent.key} has a daily cap smaller than one run, so it could never finish one`);
    assert.ok(agent.defaults.scheduleMinutes >= 5, `${agent.key} would run too often`);
  }
});

test("the writer no longer sends anything", () => {
  // It used to create the proposal and email it. Sending is dispatch's job
  // now, and two agents able to send the same proposal is how a company
  // receives it twice.
  const writer = agentByKey("proposal_writer");
  assert.equal(writer.reachesOutside, false);
  assert.equal(writer.handsOverTo, "proposal_dispatch");
  const source = readFileSync(path.join(root, "src/lib/agents/outreach.ts"), "utf8");
  assert.ok(!/runFollowUp/.test(source), "the old follow up runner should be gone");
});

test("dispatch keeps the follow up rules that moved with it", () => {
  const dispatch = agentByKey("proposal_dispatch");
  assert.equal(dispatch.defaults.settings.max_follow_ups, 3);
  assert.equal(dispatch.defaults.settings.business_day_window, 7);
  assert.ok(dispatch.defaults.dailyLimit <= 100);
});

test("a proposal is only timed when the recipient's country is actually known", () => {
  // Guessing the timezone is how a proposal lands at four in the morning,
  // which is the one thing this agent exists to prevent.
  assert.equal(resolveCompanyClock({ country: "Atlantis" }), null);
  assert.equal(resolveCompanyClock({}), null);
  assert.ok(resolveCompanyClock({ country: "United States" }));
  // And it can be worked out from a phone number or a domain when the
  // country field is empty.
  assert.ok(resolveCompanyClock({ phones: ["+971 4 123 4567"] }));
  assert.ok(resolveCompanyClock({ domain: "example.com.br" }));
});

test("the working week follows the country, not ours", () => {
  // Saudi Arabia works Sunday to Thursday. Sending on their Friday is the
  // same mistake as sending on our Sunday.
  const saudi = resolveCompanyClock({ country: "Saudi Arabia" });
  assert.ok(saudi.workdays.includes(0), "Sunday is a working day there");
  assert.ok(!saudi.workdays.includes(5), "Friday is not");
  const us = resolveCompanyClock({ country: "United States" });
  assert.ok(!us.workdays.includes(0));
  assert.ok(us.workdays.includes(1));
});

test("a closed office is given the next moment it opens, never now", () => {
  const clock = resolveCompanyClock({ country: "United States", city: "New York" });
  // Three in the morning in New York.
  const night = new Date("2026-11-25T08:00:00Z");
  const status = clockStatus(clock, night);
  assert.notEqual(status.state, "open");
  assert.ok(status.nextOpen instanceof Date, "there must be a next opening to wait for");
  assert.ok(status.nextOpen.getTime() > night.getTime());
  const hour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York", hour: "numeric", hour12: false,
  }).format(status.nextOpen));
  assert.ok(hour >= clock.opens && hour < clock.closes,
    `the next opening landed at ${hour} local, outside ${clock.opens}-${clock.closes}`);
});

test("an agent is due only when it is on and its interval has passed", () => {
  const base = { enabled: true, schedule_minutes: 60, last_run_at: null };
  assert.equal(agentIsDue({ ...base }), true, "never run means due");
  assert.equal(agentIsDue({ ...base, enabled: false }), false, "off is never due");

  const now = Date.now();
  const halfAnHourAgo = new Date(now - 30 * 60_000).toISOString();
  const twoHoursAgo = new Date(now - 120 * 60_000).toISOString();
  assert.equal(agentIsDue({ ...base, last_run_at: halfAnHourAgo }, now), false);
  assert.equal(agentIsDue({ ...base, last_run_at: twoHoursAgo }, now), true);
});

test("follow ups are spaced in working days, so a Friday send is not chased on Sunday", () => {
  const friday = new Date("2026-11-20T10:00:00Z");
  assert.equal(businessDaysBetween(friday, new Date("2026-11-21T10:00:00Z")), 0, "Saturday does not count");
  assert.equal(businessDaysBetween(friday, new Date("2026-11-22T10:00:00Z")), 0, "Sunday does not count");
  assert.equal(businessDaysBetween(friday, new Date("2026-11-23T10:00:00Z")), 1, "Monday is one working day on");
  assert.equal(businessDaysBetween(friday, new Date("2026-11-27T10:00:00Z")), 5);
  assert.equal(businessDaysBetween(friday, friday), 0);
  // Going backwards is not negative time.
  assert.equal(businessDaysBetween(new Date("2026-11-27T10:00:00Z"), friday), 0);
});

test("the sourcing agent targets the Americas and the Middle East", () => {
  const sourcing = agentByKey("prospect_sourcing");
  const countries = sourcing.defaults.settings.countries;
  assert.ok(Array.isArray(countries) && countries.length > 10);
  for (const country of ["United States", "Brazil", "Canada", "United Arab Emirates", "Saudi Arabia"]) {
    assert.ok(countries.includes(country), `${country} should be a target market`);
  }
});

test("the handover is a column the research pass actually reads", () => {
  // research_priority looks like the field for this and is generated, so it
  // cannot be written to. retry_requested_at is the lane the research pass
  // claims from first. Getting this wrong makes sourcing a no-op that still
  // reports success.
  const source = readFileSync(path.join(root, "src/lib/agents/prospecting.ts"), "utf8");
  assert.match(source, /set retry_requested_at = now\(\)/);
  assert.ok(!/set research_priority/.test(source), "research_priority is generated and cannot be set");
  const pass = readFileSync(path.join(root, "src/lib/prospect-research-pass.ts"), "utf8");
  assert.match(pass, /retry_requested_at is not null/);
});

test("verification looks for the status the database actually uses", () => {
  // The values are queued, skipped and enriched. Looking for 'done' would
  // quietly find nothing, for ever.
  const source = readFileSync(path.join(root, "src/lib/agents/prospecting.ts"), "utf8");
  assert.match(source, /enrichment_status = 'enriched'/);
  assert.ok(!/enrichment_status = 'done'/.test(source));
});

test("research runs as often as it is allowed to, because time is the work", () => {
  // One company means reading a live website and asking a model about it,
  // measured at about half a minute. Nothing about this step is quick, so
  // the only lever is how long and how often it is permitted to run.
  const research = agentByKey("prospect_research");
  assert.equal(research.defaults.scheduleMinutes, 5, "five minutes is the shortest the scheduler allows");
  assert.ok(research.defaults.perRunLimit >= 100, "the cap must not be what stops it; the clock should be");
  assert.equal(research.defaults.settings.run_budget_seconds, 240);
  assert.equal(research.reachesOutside, false);
});

test("research sits between sourcing and verification", () => {
  // Sourcing used to hand straight to verification, which could only ever
  // find companies somebody had already researched by hand.
  assert.equal(agentByKey("prospect_sourcing").handsOverTo, "prospect_research");
  assert.equal(agentByKey("prospect_research").handsOverTo, "prospect_verification");
  assert.equal(agentByKey("prospect_verification").handsOverFrom, "prospect_research");
});

test("research owns the run, because nothing happens without one", () => {
  // The schedule has been calling the research endpoint every five minutes
  // for weeks and doing nothing, because it only advances a run somebody
  // started and runs expire after four hours.
  const source = readFileSync(path.join(root, "src/lib/agents/research.ts"), "utf8");
  assert.match(source, /startResearchRun/);
  assert.match(source, /advanceResearchRun/);
});

test("a website engagement carries accessibility, chat and agents; nothing else does", () => {
  const source = readFileSync(path.join(root, "src/lib/deals-ai.ts"), "utf8");
  assert.match(source, /WEB_ENGAGEMENT_ADDITIONS/);
  assert.match(source, /accessibility controls/i);
  assert.match(source, /AI chat assistant as an option/i);
  assert.match(source, /agentic features/i);
  // Gated, so an identity project does not get offered screen reader
  // structure. That drift is what the surrounding rules exist to prevent.
  assert.match(source, /isWebEngagement\(/);
  const uses = (source.match(/isWebEngagement\(/g) || []).length;
  assert.ok(uses >= 4, "the gate should guard every proposal writer, not just one");
});

test("nothing is claimed to a company until it has been checked", () => {
  // A proposal opened by telling Arista Networks their website does not
  // respond on www.arista.com. It responds. Everything else in a proposal is
  // a judgement they might weigh; this is a fact they can disprove in four
  // seconds, and once they have, the rest is not worth reading.
  const claims = agentByKey("claim_verification");
  assert.ok(claims, "the claim checker should be registered");
  assert.equal(claims.reachesOutside, false);
  assert.equal(claims.handsOverTo, "proposal_writer");
  assert.equal(agentByKey("proposal_writer").handsOverFrom, "claim_verification");
  assert.equal(agentByKey("address_confirmation").handsOverTo, "claim_verification");
});

test("brand validation stands between research and finding an address", () => {
  // A record about two companies at once must be caught before anybody
  // spends a search looking for the wrong company's address.
  assert.equal(agentByKey("prospect_verification").handsOverTo, "brand_validation");
  assert.equal(agentByKey("brand_validation").handsOverTo, "address_confirmation");
  assert.equal(agentByKey("address_confirmation").handsOverFrom, "brand_validation");
  assert.equal(agentByKey("brand_validation").reachesOutside, false);
});
