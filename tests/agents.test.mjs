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

const { AGENTS, agentByKey, agentIsDue, businessDaysBetween } = await import(pathToFileURL(bundle).href);

test("all seven agents are registered, each one only once", () => {
  assert.equal(AGENTS.length, 7);
  const keys = AGENTS.map((agent) => agent.key);
  assert.equal(new Set(keys).size, 7);
  for (const key of [
    "prospect_sourcing", "prospect_verification", "address_confirmation",
    "proposal_writer", "proposal_follow_up", "deal_closing_reminder", "client_onboarding",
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

test("every agent that reaches outside starts out only preparing", () => {
  // This is the one that matters. A deploy must never be the reason a
  // stranger gets an email.
  for (const agent of AGENTS.filter((entry) => entry.reachesOutside)) {
    assert.equal(agent.defaults.autonomy, "draft", `${agent.key} must not default to sending`);
  }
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

test("the ones that email real people are the most cautious by default", () => {
  // Ten proposals an hour would be a problem long before anybody noticed.
  const writer = agentByKey("proposal_writer");
  assert.ok(writer.defaults.dailyLimit <= 25, "the proposal agent's daily cap is too generous to start with");
  const followUp = agentByKey("proposal_follow_up");
  assert.equal(followUp.defaults.settings.max_follow_ups, 3);
  assert.equal(followUp.defaults.settings.business_day_window, 7);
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
