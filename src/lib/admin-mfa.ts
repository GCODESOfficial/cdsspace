/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { insertActivityLog } from "@/lib/activity-log";
import { sendEmail } from "@/lib/email-from";
import { brandedEmailHtml } from "@/lib/email-template";
import { consumeSecurityRateLimit } from "@/lib/client-login-security";
import { SUPER_ADMIN_EMAIL } from "@/lib/super-admin-identity";

/**
 * The super admin's second sign-in step.
 *
 * A correct password only starts a sign-in: it yields a short-lived "pending"
 * token, never a session. The session is issued once the same attempt also
 * proves a registered device passkey, or a one-time code sent to one of three
 * fixed destinations chosen at sign-in. The destinations live here on the
 * server and cannot be supplied or changed by the request.
 *
 * The session itself records that proof (`mfa` in the signed claims), and
 * verifyAdminCookie refuses any super-admin session without it. So a code path
 * that forgets this step cannot grant access: it fails closed.
 */

export type AdminMfaMethod = "passkey" | "personal_email" | "company_email" | "phone";
const OTP_METHODS = ["personal_email", "company_email", "phone"] as const;
type OtpMethod = (typeof OTP_METHODS)[number];

const DESTINATIONS: Record<OtpMethod, string> = {
  personal_email: process.env.SUPER_ADMIN_MFA_PERSONAL_EMAIL || "christian.john161@gmail.com",
  company_email: process.env.SUPER_ADMIN_MFA_COMPANY_EMAIL || "contact.cdsspace@gmail.com",
  phone: process.env.SUPER_ADMIN_MFA_PHONE || "+2348089539834",
};

export const ADMIN_MFA_PENDING_COOKIE = "admin_mfa_pending";
export const ADMIN_MFA_PENDING_SECONDS = 10 * 60;
const OTP_TTL_SECONDS = 10 * 60;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_SENDS = 5;
const OTP_MAX_ATTEMPTS = 5;

const SECRET = process.env.ADMIN_SESSION_SECRET || process.env.GLASHDB_SERVICE_ROLE_KEY || "";

/** HMAC with its own purpose prefix, so no other signed value can stand in. */
function mac(purpose: string, value: string) {
  return createHmac("sha256", SECRET).update(`admin-mfa:${purpose}:${value}`).digest("hex");
}

function safeEqualHex(left: string, right: string) {
  try {
    const a = Buffer.from(left, "hex");
    const b = Buffer.from(right, "hex");
    return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ---- The pending sign-in (password accepted, second step outstanding) ----

export interface AdminMfaPending {
  attemptId: string;
  email: string;
  expiresAt: number;
}

/** Issued only after the super admin's password has been verified. */
export function issueMfaPending(): { token: string; pending: AdminMfaPending } {
  const pending: AdminMfaPending = {
    attemptId: randomBytes(24).toString("base64url"),
    email: SUPER_ADMIN_EMAIL,
    expiresAt: Date.now() + ADMIN_MFA_PENDING_SECONDS * 1000,
  };
  const payload = Buffer.from(JSON.stringify(pending)).toString("base64url");
  return { token: `${payload}.${mac("pending", payload)}`, pending };
}

export function readMfaPending(token: string | null | undefined): AdminMfaPending | null {
  if (!token || !SECRET || token.length > 1024) return null;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const payload = token.slice(0, dot);
  if (!safeEqualHex(token.slice(dot + 1), mac("pending", payload))) return null;
  try {
    const pending = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AdminMfaPending;
    if (!pending.attemptId || pending.email !== SUPER_ADMIN_EMAIL) return null;
    if (!Number.isFinite(pending.expiresAt) || pending.expiresAt < Date.now()) return null;
    return pending;
  } catch {
    return null;
  }
}

export function mfaPendingCookieOptions(maxAge = ADMIN_MFA_PENDING_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict" as const,
    path: "/api/admin-login",
    maxAge,
  };
}

// ---- What the sign-in screen may offer ----

function maskEmail(email: string) {
  const [name, domain] = email.split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(3, name.length - 2))}@${domain}`;
}

function maskPhone(phone: string) {
  return `${phone.slice(0, 4)} ••• ••• ${phone.slice(-4)}`;
}

function smsConfigured() {
  return Boolean(process.env.TERMII_API_KEY);
}

export interface AdminMfaOption {
  id: AdminMfaMethod;
  label: string;
  hint: string;
  available: boolean;
  recommended?: boolean;
  unavailableReason?: string;
}

export async function adminMfaOptions(): Promise<AdminMfaOption[]> {
  const passkeys = await glashMaybeOne<{ count: string }>(
    `select count(*)::text as count from public.admin_passkeys where lower(admin_email) = lower($1)`,
    [SUPER_ADMIN_EMAIL],
  ).catch(() => null);
  const hasPasskey = Number(passkeys?.count || 0) > 0;
  return [
    {
      id: "passkey",
      label: "Device passkey",
      hint: "Fingerprint, face or screen lock on a device you registered",
      available: hasPasskey,
      recommended: true,
      unavailableReason: hasPasskey ? undefined : "No passkey registered yet. Sign in with a code, then add one under Admin security.",
    },
    { id: "personal_email", label: "Personal email", hint: maskEmail(DESTINATIONS.personal_email), available: true },
    { id: "company_email", label: "Company email", hint: maskEmail(DESTINATIONS.company_email), available: true },
    {
      id: "phone",
      label: "Phone number",
      hint: maskPhone(DESTINATIONS.phone),
      available: smsConfigured(),
      unavailableReason: smsConfigured() ? undefined : "Text messages are not set up yet.",
    },
  ];
}

// ---- One-time codes ----

function otpHash(attemptId: string, code: string) {
  return mac("otp", `${attemptId}:${code}`);
}

async function sendOtpEmail(to: string, code: string) {
  const html = brandedEmailHtml(
    `<h1 style="margin:0 0 12px;font-size:20px;color:#0D1B39;">Your admin sign-in code</h1>
     <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;">Someone entered the correct super admin password and asked for a code here. Enter it on the sign-in screen to finish.</p>
     <p style="margin:0 0 18px;font-size:32px;font-weight:700;letter-spacing:8px;color:#0A4FE8;">${code}</p>
     <p style="margin:0;font-size:13px;line-height:1.6;color:#64748B;">The code expires in 10 minutes and works once. If this was not you, the password is known to someone else: change it now and do not share this code.</p>`,
    { eyebrow: "Admin security", preheader: `Your CDS Space admin sign-in code is ${code}` },
  );
  await sendEmail({
    to,
    subject: `${code} is your CDS Space admin sign-in code`,
    html,
    text: `Your CDS Space admin sign-in code is ${code}. It expires in 10 minutes and works once. If this was not you, change the super admin password now.`,
    fromName: "CDS Space Security",
  });
}

async function sendOtpSms(to: string, code: string) {
  const apiKey = process.env.TERMII_API_KEY;
  if (!apiKey) throw new Error("Text messages are not set up yet.");
  const base = (process.env.TERMII_BASE_URL || "https://api.ng.termii.com").replace(/\/$/, "");
  const response = await fetch(`${base}/api/sms/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      to: to.replace(/[^\d]/g, ""),
      from: process.env.TERMII_SENDER_ID || "N-Alert",
      sms: `Your CDS Space admin sign-in code is ${code}. It expires in 10 minutes. Do not share it.`,
      type: "plain",
      channel: process.env.TERMII_CHANNEL || "dnd",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Text message could not be sent (${response.status}).`);
}

type StepResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; status: number };

export async function sendAdminMfaCode(
  pending: AdminMfaPending,
  method: unknown,
  context: { ipHash: string },
): Promise<StepResult<{ sentTo: string; resendInSeconds: number }>> {
  if (!OTP_METHODS.includes(method as OtpMethod)) return { ok: false, error: "Choose where to send the code.", status: 400 };
  const chosen = method as OtpMethod;
  if (chosen === "phone" && !smsConfigured()) return { ok: false, error: "Text messages are not set up yet. Choose an email instead.", status: 400 };

  const sent = await glashQuery<{ created_at: string }>(
    `select created_at from public.admin_mfa_challenges
      where attempt_id = $1 and method = any($2::text[])
      order by created_at desc`,
    [pending.attemptId, [...OTP_METHODS]],
  );
  if (sent.length >= OTP_MAX_SENDS) return { ok: false, error: "Too many codes requested. Sign in again to start over.", status: 429 };
  const lastSentMs = sent[0] ? new Date(sent[0].created_at).getTime() : 0;
  const waitSeconds = Math.ceil((lastSentMs + OTP_RESEND_SECONDS * 1000 - Date.now()) / 1000);
  if (waitSeconds > 0) return { ok: false, error: `Wait ${waitSeconds} seconds before asking for another code.`, status: 429 };

  const limited = await consumeSecurityRateLimit({ bucket: "admin-mfa-send", identifier: SUPER_ADMIN_EMAIL, limit: 12, windowSeconds: 60 * 60, blockSeconds: 30 * 60 });
  if (limited) return { ok: false, error: "Too many codes requested. Try again later.", status: 429 };

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  // Only the newest code is live.
  await glashQuery(
    `update public.admin_mfa_challenges set expires_at = now()
      where attempt_id = $1 and method = any($2::text[]) and consumed_at is null and expires_at > now()`,
    [pending.attemptId, [...OTP_METHODS]],
  );
  const row = await glashMaybeOne<{ id: string }>(
    `insert into public.admin_mfa_challenges (attempt_id, admin_email, method, secret_hash, expires_at, ip_hash)
     values ($1, $2, $3, $4, now() + make_interval(secs => $5), $6)
     returning id`,
    [pending.attemptId, SUPER_ADMIN_EMAIL, chosen, otpHash(pending.attemptId, code), OTP_TTL_SECONDS, context.ipHash],
  );

  try {
    if (chosen === "phone") await sendOtpSms(DESTINATIONS.phone, code);
    else await sendOtpEmail(DESTINATIONS[chosen], code);
  } catch (error) {
    console.error("[admin-mfa] code delivery failed:", error);
    // A code that never left must not stay live or count against the resend wait.
    if (row?.id) await glashQuery(`delete from public.admin_mfa_challenges where id = $1`, [row.id]).catch(() => undefined);
    return { ok: false, error: "The code could not be sent. Try again or choose another option.", status: 502 };
  }

  return {
    ok: true,
    sentTo: chosen === "phone" ? maskPhone(DESTINATIONS.phone) : maskEmail(DESTINATIONS[chosen]),
    resendInSeconds: OTP_RESEND_SECONDS,
  };
}

export async function verifyAdminMfaCode(pending: AdminMfaPending, code: unknown): Promise<StepResult<{ method: AdminMfaMethod }>> {
  const entered = String(code ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(entered)) return { ok: false, error: "Enter the 6-digit code.", status: 400 };

  // Count the attempt before comparing, in one statement, so parallel guesses
  // cannot each see "attempts remaining".
  const challenge = await glashMaybeOne<{ id: string; method: OtpMethod; secret_hash: string; attempts: number }>(
    `update public.admin_mfa_challenges set attempts = attempts + 1
      where id = (
        select id from public.admin_mfa_challenges
         where attempt_id = $1 and method = any($2::text[]) and consumed_at is null and expires_at > now()
         order by created_at desc limit 1
      )
      returning id, method, secret_hash, attempts`,
    [pending.attemptId, [...OTP_METHODS]],
  );
  if (!challenge) return { ok: false, error: "That code has expired. Ask for a new one.", status: 400 };
  if (challenge.attempts > OTP_MAX_ATTEMPTS) {
    await glashQuery(`update public.admin_mfa_challenges set expires_at = now() where id = $1`, [challenge.id]);
    return { ok: false, error: "Too many wrong codes. Ask for a new one.", status: 429 };
  }
  if (!safeEqualHex(challenge.secret_hash, otpHash(pending.attemptId, entered))) {
    const left = OTP_MAX_ATTEMPTS - challenge.attempts;
    return { ok: false, error: left > 0 ? `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code is not right. Ask for a new one.", status: 401 };
  }
  // Single use: only the request that flips consumed_at wins.
  const consumed = await glashMaybeOne<{ id: string }>(
    `update public.admin_mfa_challenges set consumed_at = now() where id = $1 and consumed_at is null returning id`,
    [challenge.id],
  );
  if (!consumed) return { ok: false, error: "That code has already been used.", status: 400 };
  return { ok: true, method: challenge.method };
}

// ---- Passkeys (WebAuthn) ----

export interface RelyingParty {
  id: string;
  origin: string;
}

/**
 * The site a passkey belongs to, taken from the request but only accepted
 * when it is this platform's own domain (or localhost outside production).
 */
export function relyingPartyFor(request: { headers: Headers }): RelyingParty | null {
  const host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "").split(",")[0].trim().toLowerCase();
  const hostname = host.replace(/:\d+$/, "");
  let siteHost = "cdsspace.pro";
  try {
    siteHost = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").hostname.replace(/^www\./, "");
  } catch {
    // keep the default
  }
  if (hostname === siteHost || hostname.endsWith(`.${siteHost}`)) return { id: siteHost, origin: `https://${host}` };
  if (process.env.NODE_ENV !== "production" && (hostname === "localhost" || hostname === "127.0.0.1")) {
    return { id: hostname, origin: `http://${host}` };
  }
  return null;
}

interface StoredPasskey {
  id: string;
  credential_id: string;
  public_key: string;
  counter: string;
  transports: string[];
  label: string;
  created_at: string;
  last_used_at: string | null;
}

async function storedPasskeys() {
  const result = await glashQuery<StoredPasskey>(
    `select id, credential_id, public_key, counter::text as counter, transports, label, created_at, last_used_at
       from public.admin_passkeys where lower(admin_email) = lower($1) order by created_at asc`,
    [SUPER_ADMIN_EMAIL],
  );
  return result;
}

async function storeWebAuthnChallenge(attemptId: string, method: "passkey" | "passkey_registration", challenge: string) {
  await glashQuery(
    `update public.admin_mfa_challenges set expires_at = now()
      where attempt_id = $1 and method = $2 and consumed_at is null and expires_at > now()`,
    [attemptId, method],
  );
  await glashQuery(
    `insert into public.admin_mfa_challenges (attempt_id, admin_email, method, secret_hash, expires_at)
     values ($1, $2, $3, $4, now() + interval '5 minutes')`,
    [attemptId, SUPER_ADMIN_EMAIL, method, challenge],
  );
}

/** The live challenge for an attempt, consumed as it is read: one try each. */
async function takeWebAuthnChallenge(attemptId: string, method: "passkey" | "passkey_registration") {
  const row = await glashMaybeOne<{ secret_hash: string }>(
    `update public.admin_mfa_challenges set consumed_at = now()
      where id = (
        select id from public.admin_mfa_challenges
         where attempt_id = $1 and method = $2 and consumed_at is null and expires_at > now()
         order by created_at desc limit 1
      )
      returning secret_hash`,
    [attemptId, method],
  );
  return row?.secret_hash || null;
}

export async function passkeySignInOptions(pending: AdminMfaPending, rp: RelyingParty) {
  const passkeys = await storedPasskeys();
  if (!passkeys.length) return null;
  const options = await generateAuthenticationOptions({
    rpID: rp.id,
    userVerification: "required",
    allowCredentials: passkeys.map((key) => ({ id: key.credential_id, transports: key.transports as any })),
  });
  await storeWebAuthnChallenge(pending.attemptId, "passkey", options.challenge);
  return options;
}

export async function verifyPasskeySignIn(pending: AdminMfaPending, rp: RelyingParty, response: any): Promise<StepResult<{ method: AdminMfaMethod }>> {
  const challenge = await takeWebAuthnChallenge(pending.attemptId, "passkey");
  if (!challenge) return { ok: false, error: "The passkey request expired. Try again.", status: 400 };
  const passkey = (await storedPasskeys()).find((key) => key.credential_id === response?.id);
  if (!passkey) return { ok: false, error: "That passkey is not registered for this account.", status: 401 };
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
      credential: {
        id: passkey.credential_id,
        publicKey: new Uint8Array(Buffer.from(passkey.public_key, "base64url")),
        counter: Number(passkey.counter),
        transports: passkey.transports as any,
      },
    });
    if (!result.verified) return { ok: false, error: "The passkey could not be verified.", status: 401 };
    await glashQuery(
      `update public.admin_passkeys set counter = $2, last_used_at = now() where id = $1`,
      [passkey.id, result.authenticationInfo.newCounter],
    );
    return { ok: true, method: "passkey" };
  } catch (error) {
    console.error("[admin-mfa] passkey verification failed:", error);
    return { ok: false, error: "The passkey could not be verified.", status: 401 };
  }
}

/** Registration is only reachable from an already fully signed-in super admin. */
const REGISTRATION_ATTEMPT = `register:${createHash("sha256").update(SUPER_ADMIN_EMAIL).digest("hex").slice(0, 16)}`;

export async function passkeyRegistrationOptions(rp: RelyingParty) {
  const passkeys = await storedPasskeys();
  const options = await generateRegistrationOptions({
    rpName: "CDS Space Admin",
    rpID: rp.id,
    userName: SUPER_ADMIN_EMAIL,
    userDisplayName: "CDS Space Super Admin",
    userID: new Uint8Array(createHash("sha256").update(`cds-super-admin:${SUPER_ADMIN_EMAIL}`).digest()),
    attestationType: "none",
    excludeCredentials: passkeys.map((key) => ({ id: key.credential_id, transports: key.transports as any })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  await storeWebAuthnChallenge(REGISTRATION_ATTEMPT, "passkey_registration", options.challenge);
  return options;
}

export async function completePasskeyRegistration(rp: RelyingParty, response: any, label: unknown): Promise<StepResult> {
  const challenge = await takeWebAuthnChallenge(REGISTRATION_ATTEMPT, "passkey_registration");
  if (!challenge) return { ok: false, error: "The passkey request expired. Try again.", status: 400 };
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.id,
      requireUserVerification: true,
    });
    if (!result.verified || !result.registrationInfo) return { ok: false, error: "The passkey could not be registered.", status: 400 };
    const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    await glashQuery(
      `insert into public.admin_passkeys (admin_email, credential_id, public_key, counter, transports, device_type, backed_up, label)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        SUPER_ADMIN_EMAIL,
        credential.id,
        Buffer.from(credential.publicKey).toString("base64url"),
        credential.counter,
        (response?.response?.transports as string[] | undefined) || [],
        credentialDeviceType,
        credentialBackedUp,
        String(label || "").trim().slice(0, 60) || "Passkey",
      ],
    );
    void logMfaEvent("admin.mfa.passkey_added", "Passkey added to super admin sign-in", {});
    return { ok: true };
  } catch (error) {
    console.error("[admin-mfa] passkey registration failed:", error);
    return { ok: false, error: "The passkey could not be registered.", status: 400 };
  }
}

export async function listPasskeys() {
  return (await storedPasskeys()).map((key) => ({ id: key.id, label: key.label, createdAt: key.created_at, lastUsedAt: key.last_used_at }));
}

export async function removePasskey(id: string) {
  const removed = await glashMaybeOne<{ id: string }>(
    `delete from public.admin_passkeys where id = $1 and lower(admin_email) = lower($2) returning id`,
    [id, SUPER_ADMIN_EMAIL],
  ).catch(() => null);
  if (removed) void logMfaEvent("admin.mfa.passkey_removed", "Passkey removed from super admin sign-in", {});
  return Boolean(removed);
}

// ---- The finished sign-in ----

/** The signed proof a super-admin session must carry (see verifyAdminCookie). */
export function superAdminClaims(method: AdminMfaMethod) {
  const now = new Date().toISOString();
  return {
    role: "super_admin" as const,
    email: SUPER_ADMIN_EMAIL,
    name: "Admin",
    permissions: ["all"],
    issuedAt: now,
    mfa: { at: now, method },
  };
}

export function logMfaEvent(action: string, label: string, metadata: Record<string, unknown>) {
  return insertActivityLog({
    actor_kind: "admin",
    actor_id: SUPER_ADMIN_EMAIL,
    actor_name: "Admin",
    actor_is_admin: true,
    action,
    page: "login",
    resource_type: "admin_session",
    resource_label: label,
    metadata,
  }).catch((error) => console.error("[audit] admin mfa log failed:", error));
}
