import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

// Importing the send module pulls in the database client, which demands a
// connection string at import time. A placeholder satisfies that: the test
// never opens a connection, and the real credentials must never appear here.
process.env.DATABASE_URL ||= "postgres://unused:unused@127.0.0.1:1/placeholder";
process.env.GLASHDB_URL ||= "https://placeholder.invalid";
process.env.GLASHDB_SERVICE_ROLE_KEY ||= "placeholder";
process.env.NEXT_PUBLIC_GLASHDB_URL ||= "https://placeholder.invalid";
process.env.NEXT_PUBLIC_GLASHDB_ANON_KEY ||= "placeholder";

const root = process.cwd();
const work = await mkdtemp(path.join(root, "node_modules/.cache/cds-attach-"));
const out = path.join(work, "send.mjs");
await build({
  entryPoints: [path.join(root, "src/lib/proposal-send.ts")],
  outfile: out, bundle: true, format: "esm", platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  external: ["sharp", "nodemailer", "pg"], logLevel: "silent",
});
const { resolveAttachments } = await import(pathToFileURL(out).href);

test("the sender chooses the two attachments independently", () => {
  const cases = [
    [{ attach_proposal: true, attach_profile: true }, true, true],
    [{ attach_proposal: true, attach_profile: false }, true, false],
    [{ attach_proposal: false, attach_profile: true }, false, true],
    [{ attach_proposal: false, attach_profile: false }, false, false],
  ];
  for (const [body, proposal, profile] of cases) {
    const got = resolveAttachments(body);
    assert.equal(got.attachProposal, proposal, `proposal for ${JSON.stringify(body)}`);
    assert.equal(got.attachProfile, profile, `profile for ${JSON.stringify(body)}`);
  }
});

test("resending a proposal from before this choice existed repeats what went out", () => {
  // The recorded send of an old proposal has no attach_proposal at all. Back
  // then the proposal PDF was attached exactly when the company profile was,
  // so that is what a resend has to do, or the recipient gets less the second
  // time than the first.
  assert.deepEqual(resolveAttachments({ attach_profile: true }), { attachProfile: true, attachProposal: true });
  assert.deepEqual(resolveAttachments({ attach_profile: false }), { attachProfile: false, attachProposal: false });
  assert.deepEqual(resolveAttachments({ attach_profile: true, attach_proposal: null }), { attachProfile: true, attachProposal: true });
  assert.deepEqual(resolveAttachments({}), { attachProfile: false, attachProposal: false });
});

test("only a real true counts, so a stray string cannot attach anything", () => {
  assert.deepEqual(resolveAttachments({ attach_proposal: "true", attach_profile: "yes" }), { attachProfile: false, attachProposal: false });
  assert.deepEqual(resolveAttachments({ attach_proposal: 1, attach_profile: 1 }), { attachProfile: false, attachProposal: false });
});
