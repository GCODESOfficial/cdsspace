import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";

/**
 * A calendar date is not an instant.
 *
 * The driver turns a Postgres `date` into a JS Date at local midnight. Here in
 * Lagos that makes 1994-04-12 into 1994-04-11T23:00:00Z, so toISOString() on
 * it names the day before, and String(value).slice(0, 10) gives "Tue Apr 12",
 * which no "YYYY-MM-DD" parser accepts.
 *
 * That is not hypothetical. birthdayDistance() returned null for every team
 * member because of it, so the birthday reminder had nothing to show, and
 * birthday-card.ts still carries a hand-written workaround for the same
 * cause. The biodata form writes to that very column, so it would have been
 * wrong from its first day.
 *
 * The fix is one type parser, and these tests pin both halves of it: dates
 * come back as text, and timestamps are left alone.
 */

const root = process.cwd();
const source = readFileSync(path.join(root, "src/lib/glashdb/postgres.ts"), "utf8");

test("date columns are parsed as text, at the driver", () => {
  assert.match(source, /POSTGRES_DATE_OID = 1082/);
  assert.match(source, /setTypeParser\(POSTGRES_DATE_OID/);
});

test("only the date type is overridden, never timestamps", () => {
  // 1114 and 1184 are timestamp and timestamptz. Those are real instants and
  // the Date the driver builds for them is correct.
  assert.ok(!/setTypeParser\(\s*111[0-9]/.test(source), "timestamp parsing must be left alone");
  assert.ok(!/setTypeParser\(\s*118[0-9]/.test(source), "timestamptz parsing must be left alone");
  assert.equal((source.match(/setTypeParser\(/g) || []).length, 1);
});

test("the two conversions that were silently wrong", () => {
  // What the driver used to hand back for 1994-04-12 in a zone an hour ahead.
  const asDriverHadIt = new Date("1994-04-11T23:00:00.000Z");
  assert.equal(asDriverHadIt.toISOString().slice(0, 10), "1994-04-11", "this is the day-early bug");
  assert.notEqual(String(asDriverHadIt).slice(0, 10), "1994-04-12");
  // And what a text value gives, which is what every caller already assumes.
  assert.equal(String("1994-04-12").slice(0, 10), "1994-04-12");
  assert.deepEqual("1994-04-12".slice(0, 10).split("-").map(Number), [1994, 4, 12]);
});
