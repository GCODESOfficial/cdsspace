import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/**
 * Who may run a scheduled job by asking for its URL.
 *
 * Every cron route used to let the request through when CRON_SECRET was
 * unset. That is a convenience for a developer with no environment file and
 * an open door in production: the paths are in the repository, and behind
 * them are sending proposals to clients, cutting staff sessions and a
 * retention job that deletes data.
 *
 * It is not hypothetical here. The secret has already gone missing on this
 * project once: the jobs failed for weeks with no secret in GitHub Actions,
 * and the local file held two different values. A missing secret has to fail
 * shut, because the moment the door opens is the moment nobody is watching.
 */

const root = process.cwd();
const cacheRoot = path.join(root, "node_modules/.cache");
await mkdir(cacheRoot, { recursive: true });
const work = await mkdtemp(path.join(cacheRoot, "cds-cron-auth-"));
const bundle = path.join(work, "cron-auth.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/security/cron-auth.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

const { authorizeCronRequest, cronRequestAllowed } = await import(pathToFileURL(bundle).href);

const asRequest = (authorization) => ({ headers: { get: (name) => (name.toLowerCase() === "authorization" ? authorization : null) } });

function withEnv(env, run) {
  const before = { CRON_SECRET: process.env.CRON_SECRET, NODE_ENV: process.env.NODE_ENV };
  try {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return run();
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("a missing secret closes the door in production", () => {
  // The whole point: no credential configured must not mean no credential
  // required.
  withEnv({ CRON_SECRET: undefined, NODE_ENV: "production" }, () => {
    const result = authorizeCronRequest(asRequest(null));
    assert.equal(result.ok, false);
    assert.match(result.reason, /CRON_SECRET is unset/);
  });
});

test("a missing secret still lets a developer work locally", () => {
  withEnv({ CRON_SECRET: undefined, NODE_ENV: "development" }, () => {
    assert.equal(cronRequestAllowed(asRequest(null)), true);
  });
});

test("the right secret is accepted and a wrong one is not", () => {
  withEnv({ CRON_SECRET: "s3cret-value", NODE_ENV: "production" }, () => {
    assert.equal(cronRequestAllowed(asRequest("Bearer s3cret-value")), true);
    assert.equal(cronRequestAllowed(asRequest("Bearer wrong-value")), false);
    assert.equal(cronRequestAllowed(asRequest("Bearer ")), false);
    assert.equal(cronRequestAllowed(asRequest("")), false);
    assert.equal(cronRequestAllowed(asRequest(null)), false);
  });
});

test("a secret of the right length but wrong content is refused", () => {
  // Guards the constant-time comparison: same length is the case it has to
  // get right, and the case a careless rewrite breaks.
  withEnv({ CRON_SECRET: "aaaaaaaaaaaa", NODE_ENV: "production" }, () => {
    assert.equal(cronRequestAllowed(asRequest("Bearer bbbbbbbbbbbb")), false);
  });
});

test("the scheme has to be Bearer, and the bare secret is not enough", () => {
  withEnv({ CRON_SECRET: "s3cret-value", NODE_ENV: "production" }, () => {
    assert.equal(cronRequestAllowed(asRequest("s3cret-value")), false);
    assert.equal(cronRequestAllowed(asRequest("Basic s3cret-value")), false);
    assert.equal(cronRequestAllowed(asRequest("bearer s3cret-value")), false);
  });
});

test("no cron route keeps its own copy of the check", () => {
  // One route left behind is one open endpoint, and the old pattern is easy
  // to reintroduce by copying a neighbouring file.
  const cronDir = path.join(root, "src/app/api/cron");
  const offenders = [];
  for (const entry of readdirSync(cronDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(cronDir, entry.name, "route.ts");
    let source = "";
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!/CRON_SECRET/.test(source)) continue;
    if (/if \(!secret\) return true/.test(source)) offenders.push(entry.name);
  }
  assert.deepEqual(offenders, [], `these cron routes still allow a request when no secret is set: ${offenders.join(", ")}`);
});
