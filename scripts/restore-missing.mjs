#!/usr/bin/env node
/**
 * Puts back tracked files that have vanished from the working copy.
 *
 * The companion to check-worktree-intact.mjs. It restores only the paths that
 * are actually missing, so a file you are part way through editing is never
 * touched: nothing uncommitted can be lost by running this, at any time, by
 * mistake.
 *
 * A staged removal (`git rm`) is somebody meaning it, and is left alone.
 */
import { execFileSync } from "node:child_process";

function git(args, input) {
  return execFileSync("git", args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
}

const status = git(["status", "--porcelain=v1", "-z", "--untracked-files=no"]);
const missing = [];
for (const entry of status.split("\0")) {
  if (entry.length < 4) continue;
  if (entry[1] === "D" && entry[0] !== "D") missing.push(entry.slice(3));
}

if (!missing.length) {
  console.log("Nothing to restore: every tracked file is on disk.");
  process.exit(0);
}

// -f is safe here because the list holds only paths with no file at them.
git(["checkout-index", "-f", "-z", "--stdin"], missing.join("\0") + "\0");

const shown = missing.slice(0, 15);
console.log(`Restored ${missing.length} file(s) from git:`);
for (const path of shown) console.log(`  ${path}`);
if (missing.length > shown.length) console.log(`  ...and ${missing.length - shown.length} more`);

const after = git(["status", "--porcelain=v1", "-z", "--untracked-files=no"]);
const stillGone = after.split("\0").filter((entry) => entry.length >= 4 && entry[1] === "D" && entry[0] !== "D");
if (stillGone.length) {
  console.error(`\n${stillGone.length} file(s) could not be restored.`);
  process.exit(1);
}
console.log("\nWorktree intact.");
