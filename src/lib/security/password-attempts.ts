import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { securityHash } from "@/lib/client-login-security";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";

/**
 * How many times a password may be guessed, and what happens next.
 *
 * Three attempts, then the account stops accepting passwords for twelve
 * hours, then three more. Only wrong passwords count: a correct one clears
 * the record, so somebody who signs in every morning never approaches the
 * limit.
 *
 * A limit this tight only works because there is a way past it that does not
 * involve waiting. Anyone can start a password reset and receive a one-time
 * code by email, which is a different proof of the same identity, and that
 * path is never throttled by this. Without it, forgetting your password on a
 * Friday evening would cost you until Saturday morning. Clients go through
 * sendClientPasswordReset; staff go through src/lib/security/staff-password-reset.ts.
 *
 * It is worth being honest about the cost of a limit keyed to the account:
 * somebody who knows a colleague's email address can spend three wrong
 * guesses and take that person's password login away for twelve hours. That
 * is why the key below includes the network the attempts came from, so one
 * stranger cannot lock out the whole company, and why the reset path exists.
 * The trade is deliberate: guessing is stopped, and the person locked out
 * still has a door.
 */
export const PASSWORD_POLICY = {
  attempts: 3,
  lockSeconds: 12 * 60 * 60,
} as const;

/** The shared counter is a database row; a slow database must not hold a login. */
const STORE_TIMEOUT_MS = 2_500;

function withTimeout<T>(pending: Promise<T>, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), STORE_TIMEOUT_MS);
  });
  return Promise.race([pending, expiry]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export type PasswordAttemptState = {
  /** False once the budget is spent: no password will be checked. */
  allowed: boolean;
  /** Seconds until passwords are accepted again, when locked. */
  retryAfterSeconds: number;
  /** Guesses left before the lock, for telling the person where they stand. */
  attemptsRemaining: number;
};

/**
 * The counter key.
 *
 * Account and network together. Account alone lets a stranger lock anyone
 * out; network alone punishes everyone behind one office router for one
 * person's bad morning.
 */
function attemptKey(surface: string, identity: string, networkHash: string) {
  return securityHash(`password-attempts:${surface}`, `${identity.trim().toLowerCase()}|${networkHash}`);
}

/** The memory fallback, used only while the shared counter is unreachable. */
function localState(key: string, countFailure: boolean): PasswordAttemptState {
  const local = checkIntelligenceRateLimit(
    `password-attempts:${key}`,
    PASSWORD_POLICY.attempts,
    PASSWORD_POLICY.lockSeconds * 1000,
  );
  if (countFailure) {
    return {
      allowed: local.allowed,
      retryAfterSeconds: local.allowed ? 0 : PASSWORD_POLICY.lockSeconds,
      attemptsRemaining: local.remaining,
    };
  }
  return { allowed: true, retryAfterSeconds: 0, attemptsRemaining: PASSWORD_POLICY.attempts };
}

type Row = { request_count: number; blocked_until: string | null };

function stateFrom(row: Row | null): PasswordAttemptState {
  const blockedUntil = row?.blocked_until ? new Date(row.blocked_until).getTime() : 0;
  const remainingMs = blockedUntil - Date.now();
  if (remainingMs > 0) {
    return { allowed: false, retryAfterSeconds: Math.ceil(remainingMs / 1000), attemptsRemaining: 0 };
  }
  const used = Number(row?.request_count || 0);
  return {
    allowed: true,
    retryAfterSeconds: 0,
    attemptsRemaining: Math.max(0, PASSWORD_POLICY.attempts - used),
  };
}

/**
 * Asked before a password is checked. Read only: looking does not spend an
 * attempt, so a locked account is told it is locked rather than silently
 * having its lock extended by asking.
 */
export async function passwordAttemptState(input: {
  surface: string;
  identity: string;
  networkHash: string;
}): Promise<PasswordAttemptState> {
  const key = attemptKey(input.surface, input.identity, input.networkHash);
  return withTimeout(
    glashMaybeOne<Row>(
      `select request_count, blocked_until
         from public.security_rate_limits
        where key_hash = $1
          and window_started_at > now() - make_interval(secs => $2::int)`,
      [key, PASSWORD_POLICY.lockSeconds],
    )
      .then(stateFrom)
      .catch(() => localState(key, false)),
    () => localState(key, false),
  );
}

/**
 * Called after a password turns out to be wrong, and only then.
 *
 * The count and the lock are decided in one statement so two simultaneous
 * guesses cannot both read "two used" and both be allowed.
 */
export async function recordPasswordFailure(input: {
  surface: string;
  identity: string;
  networkHash: string;
}): Promise<PasswordAttemptState> {
  const key = attemptKey(input.surface, input.identity, input.networkHash);
  return withTimeout(
    glashMaybeOne<Row>(
      `insert into public.security_rate_limits
         (key_hash, window_started_at, request_count, blocked_until, updated_at)
       values ($1, now(), 1, null, now())
       on conflict (key_hash) do update set
         request_count = case
           when public.security_rate_limits.window_started_at <= now() - make_interval(secs => $3::int) then 1
           else public.security_rate_limits.request_count + 1
         end,
         window_started_at = case
           when public.security_rate_limits.window_started_at <= now() - make_interval(secs => $3::int) then now()
           else public.security_rate_limits.window_started_at
         end,
         blocked_until = case
           when public.security_rate_limits.blocked_until > now() then public.security_rate_limits.blocked_until
           when (
             case
               when public.security_rate_limits.window_started_at <= now() - make_interval(secs => $3::int) then 1
               else public.security_rate_limits.request_count + 1
             end
           ) >= $2::int then now() + make_interval(secs => $3::int)
           else null
         end,
         updated_at = now()
       returning request_count, blocked_until`,
      [key, PASSWORD_POLICY.attempts, PASSWORD_POLICY.lockSeconds],
    )
      .then(stateFrom)
      .catch(() => localState(key, true)),
    () => localState(key, true),
  );
}

/** A correct password forgets the failures; only wrong ones add up. */
export async function clearPasswordFailures(input: {
  surface: string;
  identity: string;
  networkHash: string;
}): Promise<void> {
  const key = attemptKey(input.surface, input.identity, input.networkHash);
  await withTimeout(
    glashQuery(`delete from public.security_rate_limits where key_hash = $1`, [key])
      .then(() => undefined)
      .catch(() => undefined),
    () => undefined,
  );
}

/**
 * What the person is told, and how they get back in.
 *
 * A limit this tight is only fair if the way past it is real, so the message
 * only offers a reset where one actually exists. Clients, team members, sub
 * admins and marketers can all reset themselves and receive a code by email.
 * The super admin password lives in the environment, where no email can change
 * it, so that one account is told the truth instead: ask an administrator.
 * Promising somebody an email that never arrives would be worse than the wait.
 */
export type ResetRoute = "self" | "administrator";

export function lockedMessage(state: PasswordAttemptState, reset: ResetRoute = "self"): string {
  const hours = Math.floor(state.retryAfterSeconds / 3600);
  const minutes = Math.ceil((state.retryAfterSeconds % 3600) / 60);
  const wait = hours > 0
    ? `${hours} hour${hours === 1 ? "" : "s"}${minutes > 0 ? ` ${minutes} minute${minutes === 1 ? "" : "s"}` : ""}`
    : `${Math.max(1, minutes)} minute${minutes === 1 ? "" : "s"}`;
  const way = reset === "self"
    ? "or reset your password now and we will email you a code"
    : "or ask an administrator to reset your password";
  return `Too many wrong passwords. Try again in ${wait}, ${way}.`;
}
