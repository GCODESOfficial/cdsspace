import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

/**
 * Nothing hands back a stored file without first asking who is asking.
 *
 * The storage gate proves an object key means what it looks like it means.
 * It says nothing about who may read the object, and that is a different
 * mistake with the same consequence: a route that takes an id out of the URL,
 * looks the row up by that id alone and streams the bytes will serve one
 * client's document to another. The check is cheap to leave out and invisible
 * once it is, because the route works perfectly for the person it was written
 * for.
 *
 * So every route that reads from storage is enumerated here and has to show
 * one of the recognised ways of establishing the reader: a session, an admin
 * check with a permission, an owner column bound into the query, or an
 * unguessable share token resolved in the same statement that finds the file.
 *
 * A new route that streams a file and shows none of these fails the build.
 * If one legitimately needs a way of authorising that is not on this list,
 * add it here deliberately, so that the decision is visible in a diff rather
 * than absent from one.
 */

const API_ROOT = new URL("../src/app/api/", import.meta.url);

/** Anything that reads bytes out of a bucket. */
const READS_STORAGE = /\.download\(|createSignedUrl/;

/**
 * The recognised ways to establish who is asking.
 *
 * Session helpers name the reader. The column patterns are the ones that tie
 * the row to that reader inside the query itself, which is the only placement
 * that cannot be forgotten halfway down a function.
 */
const GUARDS = [
  // Who is asking.
  /\bverifyUser\s*\(/,
  /\bgetAdminSession(Async)?\s*\(/,
  /\bverifyAdminCookie\s*\(/,
  /\brequireAdmin[A-Za-z]*\s*\(/,
  /\brequireFinanceAdminAsync\s*\(/,
  /\bgetTeamSession\s*\(/,
  /\breadClientDashboardSessionUser\s*\(/,
  /\bgetCreateActorFromRequest\s*\(/,
  /\bgetChatViewer\s*\(/,
  /\bgetTaskboardViewer\s*\(/,
  /\bcanActorReadDoc\s*\(/,
  /\bgetClientAccount[A-Za-z]*\s*\(/,
  // What they are allowed to reach, bound into the query.
  /\bowner_id\s*=\s*\$/,
  /\buser_id\s*=\s*\$/,
  // Any *_token column, bound in the statement that finds the file:
  // public_token, access_token, share token. The underscore is a word
  // character, so an anchored \btoken would miss access_token entirely.
  /\b[a-z_]*token\s*=\s*\$/,
  // Path scoped to the caller's own prefix.
  /startsWith\(`\$\{session\.user\.id\}\//,
];

async function routeFiles(dir = API_ROOT, found = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const next = new URL(`${encodeURIComponent(entry.name)}${entry.isDirectory() ? "/" : ""}`, dir);
    if (entry.isDirectory()) await routeFiles(next, found);
    else if (entry.name === "route.ts") found.push(next);
  }
  return found;
}

test("every route that reads a stored file establishes who is asking", async () => {
  const files = await routeFiles();
  assert.ok(files.length > 100, `expected the API tree, found ${files.length} routes`);

  const serving = [];
  const unguarded = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    if (!READS_STORAGE.test(source)) continue;
    const name = decodeURIComponent(file.pathname.split("/src/app/api/")[1]);
    serving.push(name);
    if (!GUARDS.some((guard) => guard.test(source))) unguarded.push(name);
  }

  assert.ok(serving.length >= 30, `expected the file-serving routes, found ${serving.length}`);
  assert.deepEqual(
    unguarded,
    [],
    `These routes read a stored file without any recognised way of establishing who is asking:\n  ${unguarded.join("\n  ")}\n\n`
      + "Add a session check, bind the row to its owner in the query, or resolve it through its share token. "
      + "If this route authorises some other way, add that way to GUARDS in this test so the choice is visible.",
  );
});

test("a share token is resolved in the same query that finds the file", async () => {
  // A token route that looks a file up by id alone, and only separately
  // checks the token, hands anyone with one valid link every file behind
  // every other link. These two take both in one statement.
  const pairs = [
    ["delivery/[token]/files/[fileId]/route.ts", /d\.public_token\s*=\s*\$/],
    ["drive/[token]/files/[fileToken]/route.ts", /file\.public_token\s*=\s*\$/],
  ];
  for (const [route, bound] of pairs) {
    const source = await readFile(new URL(route, API_ROOT), "utf8");
    assert.match(source, bound, `${route} must tie the file to its share token in the query`);
  }
});

test("a folder share cannot be turned into a key for files outside it", async () => {
  const source = await readFile(new URL("vault/[token]/route.ts", API_ROOT), "utf8");
  // The caller picks which file to download from a folder share, so the file
  // has to be checked back against the folder that was shared.
  assert.match(source, /share\.folder_id\s*&&\s*file\.folder_id\s*!==\s*share\.folder_id/);
});
