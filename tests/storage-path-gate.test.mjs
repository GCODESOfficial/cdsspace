import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const root = process.cwd();
const work = await mkdtemp(path.join(root, "node_modules/.cache/cds-storage-gate-"));
const bundle = path.join(work, "storage-guard.mjs");

await build({
  entryPoints: [path.join(root, "src/lib/glashdb/storage-guard.ts")],
  outfile: bundle,
  bundle: true,
  format: "esm",
  platform: "node",
  alias: { "@": path.join(root, "src"), "server-only": path.join(root, "scripts/server-only-stub.js") },
  logLevel: "silent",
});

const { assertSafeStorageKey, assertSafeStoragePrefix, assertKnownBucket, guardStorage } = await import(pathToFileURL(bundle).href);
const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("a key that climbs out of its prefix is refused, however it is spelled", () => {
  const attacks = [
    "chat-attachments/../hr-personnel/contract.pdf",
    "chat-attachments/..%2fhr-personnel/contract.pdf",
    "chat-attachments/%2e%2e/hr-personnel/contract.pdf",
    "chat-attachments/%252e%252e/secret.pdf",
    "/etc/passwd",
    "chat-attachments\\..\\hr-personnel\\contract.pdf",
    "chat-attachments//escaped.pdf",
    "chat-attachments/./same.pdf",
    "https://example.com/evil.pdf",
    "chat-attachments/good\u0000.pdf",
  ];
  for (const key of attacks) {
    assert.throws(() => assertSafeStorageKey(key), /not allowed|leave its folder|relative to its bucket|empty folder|a URL|not a valid/, key);
  }
});

test("the ordinary keys this product writes still pass", () => {
  const real = [
    "chat-attachments/6b1f9a90-3c2e-4a77-9f0b-2a1d7c9e5b33.png",
    "pending/client-deliveries/2434a2bd-df72-4193-81b9-dbe30c11b8ec/upload-1/0",
    "deliveries/2434a2bd/v1/Brand Pack/Logos/primary mark.png",
    "work-reports/0f73832a-baee-431d-ac69-fc11c5e12361/2026-11-05.pdf",
  ];
  for (const key of real) assert.equal(assertSafeStorageKey(key), key);
});

test("a bucket outside this product is refused", () => {
  assert.equal(assertKnownBucket("chat-attachments"), "chat-attachments");
  assert.throws(() => assertKnownBucket("storage"), /does not exist/);
  assert.throws(() => assertKnownBucket("../hr-personnel"), /does not exist/);
});

test("the wrapper checks before it calls through, and passes real work on", () => {
  const calls = [];
  const bucket = {
    upload: (...args) => { calls.push(["upload", ...args]); return "uploaded"; },
    remove: (...args) => { calls.push(["remove", ...args]); return "removed"; },
    download: (...args) => { calls.push(["download", ...args]); return "downloaded"; },
  };
  const guarded = guardStorage({ from: () => bucket });

  assert.equal(guarded.from("chat-attachments").upload("chat-attachments/a.png", "bytes"), "uploaded");
  assert.equal(calls.length, 1, "a valid upload reaches the client");

  assert.throws(() => guarded.from("chat-attachments").upload("../hr-personnel/pay.pdf", "bytes"), /leave its folder/);
  assert.throws(() => guarded.from("chat-attachments").remove(["ok.png", "../../hr-personnel/pay.pdf"]), /leave its folder/);
  assert.throws(() => guarded.from("chat-attachments").download("/etc/passwd"), /relative to its bucket/);
  assert.equal(calls.length, 1, "nothing refused ever reached the client");
});

test("every storage client in the product is the guarded one", async () => {
  const index = await read("src/lib/glashdb/index.ts");
  assert.match(index, /guardStorage/, "the storage client is wrapped");
  // Both the browser client and the service-role client come from storageOf,
  // so neither can reach a bucket without the gate.
  assert.match(index, /storageOf\(compatBrowser\)/);
  assert.match(index, /storageOf\(compatAdmin\)/);
  const guarded = index.split("const storageOf")[1].split("export const glashdb")[0];
  assert.match(guarded, /guardStorage\(client\.storage/);
});

test("a listing prefix keeps its trailing slash and still cannot climb", () => {
  // Folders are listed as "work-reports/<id>/" all over the product; refusing
  // the trailing slash would have broken every one of those listings.
  for (const prefix of ["", "work-reports/0f73832a/", "work-reports/0f73832a", "deliveries/"]) {
    assert.equal(assertSafeStoragePrefix(prefix), prefix);
  }
  assert.throws(() => assertSafeStoragePrefix("work-reports/../hr-personnel/"), /leave its folder/);
  assert.throws(() => assertSafeStoragePrefix("/work-reports/"), /relative to its bucket/);
});
