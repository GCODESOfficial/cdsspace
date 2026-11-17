import fs from "node:fs";
import path from "node:path";

/**
 * A key listed twice in a local env file is worse than a missing key, because
 * nothing fails. Loaders disagree about which copy wins (dotenv keeps the
 * first, a shell `source` keeps the last), so the app can authenticate against
 * one value while the hosted deployment holds the other, and the only symptom
 * is a 401 that looks like a wrong secret rather than a duplicate line.
 *
 * This happened to CRON_SECRET: two copies, dotenv read the stale first one,
 * and every scheduled job failed for weeks while the value "in .env" looked
 * correct. Never print a value here; report the key and the line numbers only.
 */

const root = process.cwd();
const FILES = [".env", ".env.local", ".env.production", ".env.production.local"];

const problems = [];

for (const name of FILES) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) continue;
  const seen = new Map();
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) return;
    const key = match[1];
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(index + 1);
  });
  for (const [key, at] of seen) {
    if (at.length > 1) problems.push({ name, key, at });
  }
}

if (problems.length > 0) {
  console.error("These env keys are defined more than once, so which value loads depends on the loader:");
  for (const { name, key, at } of problems) {
    console.error(`- ${name}: ${key} on lines ${at.join(", ")}`);
  }
  console.error("Keep one active line. Comment the others out with their values intact, never delete them.");
  process.exit(1);
}

console.log("Env duplicate check passed (no key is defined twice).");
