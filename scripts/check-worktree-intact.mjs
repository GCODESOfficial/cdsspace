#!/usr/bin/env node
/**
 * Fails when tracked files have vanished from the working copy.
 *
 * On 11 November 2026 something on this machine removed 168 tracked files:
 * every source file over about 100KB, the hero videos, the favicon, the
 * marketing artwork. Nobody noticed until a commit was about to carry the
 * deletions to GitHub, where they would have become everyone's problem.
 *
 * Git already knew. `git status` had listed all 168 as deleted, and the fix
 * was one command. What was missing was something that looks before a build
 * or a deploy and refuses to continue, which is this.
 *
 * It does not judge intent. A deliberate removal is staged (`git rm`), and
 * staged deletions are not flagged here. Only files that disappeared from
 * disk while the index still expects them are reported, which is exactly the
 * shape of an accident.
 */
import { execFileSync } from "node:child_process";

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

let status;
try {
  // -z keeps paths with spaces and quotes intact; this repo has plenty.
  status = git(["status", "--porcelain=v1", "-z", "--untracked-files=no"]);
} catch {
  // Not a git checkout, or git is unavailable: nothing to compare against.
  process.exit(0);
}

const missing = [];
for (const entry of status.split("\0")) {
  if (entry.length < 4) continue;
  const index = entry[0];
  const worktree = entry[1];
  const path = entry.slice(3);
  // " D" is deleted on disk but still in the index. "D " is a staged removal,
  // which is somebody meaning it.
  if (worktree === "D" && index !== "D") missing.push(path);
}

if (!missing.length) {
  console.log("Worktree intact (no tracked file is missing from disk).");
  process.exit(0);
}

const shown = missing.slice(0, 15);
console.error(`Worktree check failed: ${missing.length} tracked file(s) are missing from disk.`);
for (const path of shown) console.error(`  ${path}`);
if (missing.length > shown.length) console.error(`  ...and ${missing.length - shown.length} more`);
console.error("");
console.error("Nothing is lost: every one of them is in git. Put them back with");
console.error("");
console.error("  npm run restore:missing");
console.error("");
console.error("It only writes files that are absent and never overwrites one that exists,");
console.error("so uncommitted edits are safe. If a removal was deliberate, stage it with");
console.error("`git rm` and this check will accept it.");
process.exit(1);
