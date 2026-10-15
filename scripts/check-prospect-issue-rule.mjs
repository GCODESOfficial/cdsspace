#!/usr/bin/env node
// The prospect directory is ranked in SQL by the number of issues a row shows
// (public.prospect_visible_issue_count), while the row's issue badges are
// decided in TypeScript (normalizeBrandFindings, and companyForOutput in
// src/lib/prospect-checklist.ts). If the
// two rules drift, companies rank on issues nobody can see. This fails the
// build when the newest migration defining the SQL function no longer carries
// the same patterns and the same issue key as the TypeScript.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const fail = (message) => {
  console.error(`Prospect issue rule check failed: ${message}`);
  process.exit(1);
};

const brand = readFileSync(path.join(root, "src/lib/prospect-brand.ts"), "utf8");
const pattern = (name) => {
  const match = brand.match(new RegExp(`export const ${name} = \\/(.+)\\/i;`));
  if (!match) fail(`${name} is missing from src/lib/prospect-brand.ts.`);
  return match[1];
};
const patterns = [pattern("BRAND_VARIANT_PATTERN"), pattern("BRAND_INCONCLUSIVE_PATTERN")];

const output = readFileSync(path.join(root, "src/lib/prospect-checklist.ts"), "utf8");
if (!/issue !== "inconsistent_communications" \|\| brandConsistency\.some\(\(finding\) => finding\.status === "differs"\)/.test(output)) {
  fail("companyForOutput no longer hides inconsistent_communications the way public.prospect_visible_issue_count does. Update both together.");
}

const dir = path.join(root, "glashdb/migrations");
const defining = readdirSync(dir)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .filter((file) => /function public\.prospect_visible_issue_count/.test(readFileSync(path.join(dir, file), "utf8")));
if (!defining.length) fail("no migration defines public.prospect_visible_issue_count.");
const latest = defining[defining.length - 1];
const sql = readFileSync(path.join(dir, latest), "utf8");

for (const source of patterns) {
  if (!sql.includes(`~* '${source.replace(/'/g, "''")}'`)) {
    fail(`${latest} does not match the pattern /${source}/i from src/lib/prospect-brand.ts. Add a migration that updates public.prospect_visible_issue_count and rebuilds the prospect_companies_rank_* indexes.`);
  }
}
if (!sql.includes("'inconsistent_communications'")) fail(`${latest} no longer refers to the inconsistent_communications issue.`);

console.log(`Prospect issue rule check passed (${latest}).`);
