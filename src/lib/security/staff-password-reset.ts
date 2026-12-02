import "server-only";

import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { generateSalt, hashPassword } from "@/lib/team-auth";
import { brandedEmailHtml } from "@/lib/email-template";
import { sendEmail } from "@/lib/email-from";
import { clearPasswordFailures } from "@/lib/security/password-attempts";
import { consumeSecurityRateLimit } from "@/lib/client-login-security";

/**
 * Getting back into a staff account without waiting out the lock.
 *
 * Three wrong passwords now cost twelve hours on every sign-in surface. That
 * limit is only defensible if somebody who has genuinely forgotten their
 * password has a way through that does not involve finding a colleague, and
 * until this existed only client accounts had one: team members, sub admins
 * and marketers were told to ask an administrator.
 *
 * The proof is a six digit code sent to the address already on the account. It
 * is a different proof of the same identity, so it is deliberately not subject
 * to the password lock. It has its own limits instead, which are the ones that
 * matter for a code: a short life, few guesses, and a cap on how many can be
 * requested.
 *
 * Two things this must never do, both of which are easy to get wrong:
 *
 *   - Say whether an account exists. Every start returns the same answer for a
 *     real address and an invented one, so this cannot be used to find out who
 *     works here.
 *   - Let a code issued for one account be spent on another. The challenge row
 *     carries the audience and the subject, and the code is hashed together
 *     with both, so a code is only ever valid for the account it was sent for.
 */

const OTP_TTL_MINUTES = 15;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_HOUR = 5;
const RESEND_COOLDOWN_SECONDS = 60;

const OTP_SECRET = process.env.STAFF_PASSWORD_RESET_SECRET
  || process.env.TEAM_EMAIL_OTP_SECRET
  || process.env.ADMIN_SESSION_SECRET
  || process.env.GLASHDB_SERVICE_ROLE_KEY
  || "";

export type ResetAudience = "team" | "admin" | "marketer";

/**
 * The same answer whatever happened, so a caller learns nothing from it. The
 * wording promises only that a code goes out IF the account exists.
 */
const GENERIC_START = {
  ok: true as const,
  message: "If that account exists, we have sent a six digit code to the email address on it. The code expires in 15 minutes.",
};

export type StartResult = typeof GENERIC_START | { ok: false; error: string };

function generateOtp() {
  return String(randomInt(100000, 1000000));
}

/**
 * The code is hashed with the audience and the subject, never stored raw. A
 * copy of the table is therefore not a way into anybody's account, and a code
 * for one account cannot be replayed against another.
 */
function hashOtp(audience: ResetAudience, subjectId: string, otp: string) {
  if (!OTP_SECRET) throw new Error("Staff password reset is not configured.");
  return createHmac("sha256", OTP_SECRET).update(`${audience}:${subjectId}:${otp}`).digest("hex");
}

function otpMatches(expectedHash: string, audience: ResetAudience, subjectId: string, otp: string) {
  try {
    const expected = Buffer.from(expectedHash, "hex");
    const received = Buffer.from(hashOtp(audience, subjectId, otp), "hex");
    return expected.length === received.length && timingSafeEqual(expected, received);
  } catch {
    return false;
  }
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function validStaffPassword(value: unknown) {
  const password = String(value || "");
  return password.length >= 8
    && password.length <= 128
    && /[A-Z]/.test(password)
    && /[a-z]/.test(password)
    && /[0-9]/.test(password)
    && /[^A-Za-z0-9]/.test(password);
}

export const STAFF_PASSWORD_RULE = "Use 8 to 128 characters with an uppercase letter, a lowercase letter, a number and a symbol.";

type Account = { audience: ResetAudience; subjectId: string; email: string; name: string };

/**
 * Find the account behind what was typed, across the three staff stores.
 *
 * Team members may sign in with a username, so both are accepted. Only active
 * accounts are resolvable: a deactivated or closed account must not be
 * recoverable by email.
 */
async function findAccount(identifier: string): Promise<Account | null> {
  const id = identifier.trim().toLowerCase();
  if (!id) return null;

  const member = await glashMaybeOne<{ id: string; email: string; full_name: string | null }>(
    `select id, email, full_name
       from public.team_members
      where (lower(email) = $1 or lower(username) = $1)
        and is_active = true
      limit 1`,
    [id],
  ).catch(() => null);
  if (member?.email) {
    return { audience: "team", subjectId: member.id, email: member.email, name: member.full_name || "team member" };
  }

  const subAdmin = await glashMaybeOne<{ email: string; name: string | null }>(
    `select email, name
       from public.sub_admins
      where lower(email) = $1
        and is_active = true
      limit 1`,
    [id],
  ).catch(() => null);
  if (subAdmin?.email) {
    // Sub admins are keyed by email in their own table, so that is the subject.
    return { audience: "admin", subjectId: subAdmin.email.toLowerCase(), email: subAdmin.email, name: subAdmin.name || "administrator" };
  }

  const marketer = await glashMaybeOne<{ user_id: string; email: string; full_name: string | null }>(
    `select user_id, email, full_name
       from public.brand_marketers
      where lower(email) = $1
      limit 1`,
    [id],
  ).catch(() => null);
  if (marketer?.user_id && marketer.email) {
    return { audience: "marketer", subjectId: marketer.user_id, email: marketer.email, name: marketer.full_name || "marketer" };
  }

  return null;
}

async function sendResetCode(account: Account, otp: string) {
  const firstName = account.name.trim().split(/\s+/)[0] || "there";
  const html = brandedEmailHtml(
    `<h1 style="margin:0 0 14px;color:#0D1B39;font-size:24px;line-height:1.25;">Reset your password</h1>
     <p style="margin:0 0 16px;">Hello ${escapeHtml(firstName)},</p>
     <p style="margin:0 0 18px;">Enter this code to set a new password for your CDS Space account.</p>
     <div style="margin:0 0 18px;border:1px solid #DDE5F4;border-radius:12px;background:#F8FAFD;padding:18px;text-align:center;">
       <div style="font-size:12px;color:#69738D;">Your reset code</div>
       <div style="margin-top:8px;color:#0D1B39;font-family:Arial,Helvetica,sans-serif;font-size:30px;font-weight:800;letter-spacing:6px;">${escapeHtml(otp)}</div>
     </div>
     <p style="margin:0 0 12px;"><strong>This code expires in ${OTP_TTL_MINUTES} minutes.</strong></p>
     <p style="margin:0;color:#69738D;font-size:13px;line-height:1.6;">If you did not ask to reset your password, ignore this email and nothing will change. CDS Space will never ask you for this code by chat or phone.</p>`,
    { eyebrow: "Account recovery", preheader: `Your CDS Space reset code expires in ${OTP_TTL_MINUTES} minutes.` },
  );
  await sendEmail({
    to: account.email,
    subject: "Reset your CDS Space password",
    text: `Your CDS Space password reset code is ${otp}. It expires in ${OTP_TTL_MINUTES} minutes.\n\nIf you did not ask for this, ignore this email.`,
    html,
    fromName: "CDS Space Security",
  });
}

/**
 * Step one: ask for a code.
 *
 * Returns the same thing whether or not the account exists, including when the
 * email fails to send. The only distinguishable answers are the ones that
 * describe the caller rather than the account: a malformed address, or too
 * many requests from this network.
 */
export async function startStaffPasswordReset(input: {
  identifier: string;
  networkHash: string;
}): Promise<StartResult> {
  const identifier = String(input.identifier || "").trim().slice(0, 320);
  if (!identifier) return { ok: false, error: "Enter the email address or username on the account." };

  // A flood of these costs email reputation, not just compute, so the network
  // is capped before anything is looked up.
  const networkBlocked = await consumeSecurityRateLimit({
    bucket: "staff-password-reset-network",
    identifier: input.networkHash,
    limit: 10,
    windowSeconds: 60 * 60,
    blockSeconds: 60 * 60,
  });
  if (networkBlocked) {
    return { ok: false, error: "Too many reset requests from this connection. Try again later." };
  }

  try {
    const account = await findAccount(identifier);
    if (!account) return GENERIC_START;

    const existing = await glashMaybeOne<{
      id: string;
      last_sent_at: string;
      resend_count: number;
      rate_window_started_at: string;
    }>(
      `select id, created_at as last_sent_at, resend_count, rate_window_started_at
         from public.staff_password_resets
        where audience = $1 and subject_id = $2 and consumed_at is null
        order by created_at desc
        limit 1`,
      [account.audience, account.subjectId],
    );

    const now = Date.now();
    if (existing) {
      const sinceLast = now - new Date(existing.last_sent_at).getTime();
      const windowAge = now - new Date(existing.rate_window_started_at).getTime();
      // Both caps answer generically: a "wait 40 seconds" told to a stranger
      // would confirm the account exists.
      if (sinceLast < RESEND_COOLDOWN_SECONDS * 1000) return GENERIC_START;
      if (windowAge < 60 * 60 * 1000 && existing.resend_count >= OTP_MAX_SENDS_PER_HOUR) return GENERIC_START;
    }

    const otp = generateOtp();
    const otpHash = hashOtp(account.audience, account.subjectId, otp);
    const windowExpired = !existing || now - new Date(existing.rate_window_started_at).getTime() >= 60 * 60 * 1000;

    // One live challenge per account: asking again replaces the last code
    // rather than leaving several valid at once.
    await glashQuery(
      `update public.staff_password_resets
          set consumed_at = now(), updated_at = now()
        where audience = $1 and subject_id = $2 and consumed_at is null`,
      [account.audience, account.subjectId],
    );

    await glashQuery(
      `insert into public.staff_password_resets
         (id, audience, subject_id, email, otp_hash, expires_at, attempts, resend_count, rate_window_started_at)
       values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6::int), 0, $7, $8)`,
      [
        randomUUID(),
        account.audience,
        account.subjectId,
        account.email,
        otpHash,
        OTP_TTL_MINUTES,
        windowExpired ? 1 : (existing?.resend_count || 0) + 1,
        windowExpired ? new Date().toISOString() : existing!.rate_window_started_at,
      ],
    );

    await sendResetCode(account, otp);
  } catch (error) {
    // Including a send failure: telling the caller it failed would tell them
    // the address was real.
    console.error("[staff-password-reset] start failed:", error instanceof Error ? error.message : error);
  }

  return GENERIC_START;
}

export type CompleteResult = { ok: true } | { ok: false; error: string; attemptsRemaining?: number };

/** Write the new password into whichever store this account lives in. */
async function applyNewPassword(audience: ResetAudience, subjectId: string, password: string): Promise<boolean> {
  if (audience === "team") {
    const salt = generateSalt();
    await glashQuery(
      `update public.team_members
          set password_hash = $2, password_salt = $3, updated_at = now()
        where id = $1`,
      [subjectId, hashPassword(password, salt), salt],
    );
    // Every signed-in device loses its session: if somebody else knew the old
    // password, the reset must end their access too. Revoked rather than
    // deleted, so the device history still shows what happened and why.
    await glashQuery(
      `update public.team_device_sessions
          set revoked_at = now(), revoke_reason = 'password_reset'
        where team_member_id = $1 and revoked_at is null`,
      [subjectId],
    ).catch(() => undefined);
    return true;
  }

  if (audience === "admin") {
    const hash = await bcrypt.hash(password, 10);
    await glashQuery(
      `update public.sub_admins set password = $2 where lower(email) = $1`,
      [subjectId, hash],
    );
    return true;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const admin = getGlashDbAdmin() as any;
  if (!admin?.auth?.admin?.updateUserById) return false;
  const { error } = await admin.auth.admin.updateUserById(subjectId, { password });
  return !error;
}

/**
 * Step two: spend the code and set the new password.
 *
 * A wrong code costs an attempt. Five wrong codes end the challenge outright,
 * so a six digit code cannot be worked through.
 */
export async function completeStaffPasswordReset(input: {
  identifier: string;
  otp: string;
  password: string;
  networkHash: string;
}): Promise<CompleteResult> {
  const otp = String(input.otp || "").trim();
  if (!/^\d{6}$/.test(otp)) return { ok: false, error: "Enter the six digit code from the email." };
  if (!validStaffPassword(input.password)) return { ok: false, error: STAFF_PASSWORD_RULE };

  const networkBlocked = await consumeSecurityRateLimit({
    bucket: "staff-password-reset-verify",
    identifier: input.networkHash,
    limit: 30,
    windowSeconds: 60 * 60,
    blockSeconds: 60 * 60,
  });
  if (networkBlocked) return { ok: false, error: "Too many attempts from this connection. Try again later." };

  const account = await findAccount(input.identifier);
  // The same wording as a wrong code, so this cannot be used to test addresses.
  const wrong = { ok: false as const, error: "That code is not right, or it has expired. Request a new one." };
  if (!account) return wrong;

  const challenge = await glashMaybeOne<{ id: string; otp_hash: string; attempts: number; expired: boolean }>(
    `select id, otp_hash, attempts, (expires_at <= now()) as expired
       from public.staff_password_resets
      where audience = $1 and subject_id = $2 and consumed_at is null
      order by created_at desc
      limit 1`,
    [account.audience, account.subjectId],
  );
  if (!challenge || challenge.expired) return wrong;

  if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
    await glashQuery(
      `update public.staff_password_resets set consumed_at = now(), updated_at = now() where id = $1`,
      [challenge.id],
    );
    return wrong;
  }

  if (!otpMatches(challenge.otp_hash, account.audience, account.subjectId, otp)) {
    const spent = await glashMaybeOne<{ attempts: number }>(
      `update public.staff_password_resets
          set attempts = attempts + 1,
              consumed_at = case when attempts + 1 >= $2::int then now() else consumed_at end,
              updated_at = now()
        where id = $1
       returning attempts`,
      [challenge.id, OTP_MAX_ATTEMPTS],
    );
    const used = spent?.attempts ?? OTP_MAX_ATTEMPTS;
    return { ...wrong, attemptsRemaining: Math.max(0, OTP_MAX_ATTEMPTS - used) };
  }

  const applied = await applyNewPassword(account.audience, account.subjectId, input.password);
  if (!applied) {
    return { ok: false, error: "The password could not be updated. Request a new code and try again." };
  }

  // The code is spent whether or not anything else goes wrong after this.
  await glashQuery(
    `update public.staff_password_resets set consumed_at = now(), updated_at = now() where id = $1`,
    [challenge.id],
  );

  // The point of the reset: the person can sign in now, not in twelve hours.
  // The lock is keyed by network as well as account, so the network that asked
  // for the code is the one cleared.
  await clearPasswordFailures({ surface: account.audience, identity: account.email, networkHash: input.networkHash });
  if (account.audience === "team") {
    await clearPasswordFailures({ surface: "team", identity: input.identifier, networkHash: input.networkHash });
  }

  return { ok: true };
}
