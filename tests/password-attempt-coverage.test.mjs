import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

/**
 * Every door that checks a password must count the wrong guesses.
 *
 * The limit added in src/lib/security/password-attempts.ts is only worth
 * anything if it is on all of them. A browser sign-in capped at three guesses
 * while the mobile endpoint for the same account accepts unlimited ones is not
 * a limit, it is a detour. This test exists because that is exactly the shape
 * of the mistake a future login route will make: someone copies an older
 * handler that predates the policy.
 *
 * It also pins the surface names. The counter key is surface plus account plus
 * network, so the web and mobile handlers for one account must pass the same
 * surface string. If they drift apart ("team" against "team-mobile") each door
 * silently gets its own budget of three and the total becomes six.
 */

const root = process.cwd();

const SURFACES = [
  { file: "src/app/api/admin-login/route.ts", surface: "admin", what: "admin sign-in (browser)" },
  { file: "src/app/api/mobile/v1/admin/login/route.ts", surface: "admin", what: "admin sign-in (app)" },
  { file: "src/app/api/team/login/route.ts", surface: "team", what: "team sign-in (browser)" },
  { file: "src/app/api/mobile/v1/team/login/route.ts", surface: "team", what: "team sign-in (app)" },
  { file: "src/lib/client-login-flow.ts", surface: "client", what: "client sign-in (browser and app)" },
  { file: "src/lib/actions/marketer-auth.ts", surface: "marketer", what: "marketer sign-in" },
];

for (const entry of SURFACES) {
  test(`${entry.what} counts wrong passwords`, async () => {
    const source = await readFile(path.join(root, entry.file), "utf8");

    assert.match(
      source,
      /passwordAttemptState\(/,
      `${entry.file} must ask whether the account is locked BEFORE checking the password`,
    );
    assert.match(
      source,
      /recordPasswordFailure\(/,
      `${entry.file} must spend an attempt when the password turns out to be wrong`,
    );
    assert.match(
      source,
      /clearPasswordFailures\(/,
      `${entry.file} must forget the failures once a correct password arrives`,
    );
    assert.match(
      source,
      new RegExp(`surface:\\s*["']${entry.surface}["']`),
      `${entry.file} must use the shared surface name "${entry.surface}" so the browser and the app share one budget`,
    );
  });
}

test("the policy is three attempts and a twelve hour wait", async () => {
  const source = await readFile(path.join(root, "src/lib/security/password-attempts.ts"), "utf8");
  assert.match(source, /attempts:\s*3\b/, "the budget must be three attempts");
  assert.match(source, /lockSeconds:\s*12\s*\*\s*60\s*\*\s*60\b/, "the lock must be twelve hours");
});

test("a reset is only offered where one exists", async () => {
  const source = await readFile(path.join(root, "src/lib/security/password-attempts.ts"), "utf8");
  assert.match(source, /we will email you a code/);
  assert.match(source, /ask an administrator to reset your password/);

  // Team, sub admin and marketer accounts can now recover themselves with an
  // emailed code, so their locked message offers it.
  for (const file of [
    "src/app/api/team/login/route.ts",
    "src/app/api/mobile/v1/team/login/route.ts",
    "src/lib/actions/marketer-auth.ts",
  ]) {
    const handler = await readFile(path.join(root, file), "utf8");
    assert.doesNotMatch(
      handler,
      /lockedMessage\([^)]*["']administrator["']\)/,
      `${file} has a self-serve reset now, so it must not send people to an administrator`,
    );
  }

  // The admin doors serve two different kinds of account, so they must decide
  // per sign-in rather than hard-coding either answer. The super admin
  // password is in the environment and no email can change it.
  for (const file of [
    "src/app/api/admin-login/route.ts",
    "src/app/api/mobile/v1/admin/login/route.ts",
  ]) {
    const handler = await readFile(path.join(root, file), "utf8");
    assert.match(handler, /isSuperAdminIdentity\(/, `${file} must tell a super admin apart from a sub admin`);
    assert.match(handler, /lockedMessage\([a-zA-Z]+, resetRoute\)/, `${file} must use the per-account reset route`);
  }
});

test("the staff reset never reveals whether an account exists", async () => {
  const source = await readFile(path.join(root, "src/lib/security/staff-password-reset.ts"), "utf8");

  // One shared answer, returned for a real account, an invented one, and a
  // failed send alike. If this ever branches, the endpoint becomes a way to
  // find out who works here.
  const starts = source.match(/return GENERIC_START;/g) || [];
  assert.ok(starts.length >= 4, "every ordinary path through the start must return the same answer");

  // A wrong code and an unknown account must read identically too.
  assert.match(source, /const wrong = \{[\s\S]*?That code is not right/);
  assert.match(source, /if \(!account\) return wrong;/);
});

test("a reset code is bound to one account and cannot be ground down", async () => {
  const source = await readFile(path.join(root, "src/lib/security/staff-password-reset.ts"), "utf8");

  // The code is hashed with the audience and the subject, so a code mailed to
  // one person is not valid for anybody else, and the stored value is not a
  // code anyone can use.
  assert.match(source, /createHmac\("sha256", OTP_SECRET\)\.update\(`\$\{audience\}:\$\{subjectId\}:\$\{otp\}`\)/);
  assert.match(source, /timingSafeEqual/);

  // Six digits is only safe with a hard attempt cap behind it.
  assert.match(source, /OTP_MAX_ATTEMPTS = 5/);
  assert.match(source, /OTP_TTL_MINUTES = 15/);
  assert.match(source, /attempts \+ 1 >= \$2::int then now\(\)/, "running out of attempts must end the challenge");
});

test("a completed reset ends the lock and the old sessions", async () => {
  const source = await readFile(path.join(root, "src/lib/security/staff-password-reset.ts"), "utf8");

  // The whole point: the person signs in now, not in twelve hours.
  assert.match(source, /clearPasswordFailures\(/);

  // And whoever knew the old password loses their way in.
  assert.match(source, /team_device_sessions[\s\S]*?revoked_at = now\(\)/);
});
