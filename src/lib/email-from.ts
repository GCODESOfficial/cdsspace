/**
 * Single source of truth for outgoing email - sender address + nodemailer transport.
 *
 * SMTP authenticates with the linked Gmail account
 * (EMAIL_USER / EMAIL_PASS = contact.cdsspace@gmail.com + Gmail App Password),
 * but mail is sent AS the branded alias support@cdsspace.pro so recipients never
 * see the raw @gmail.com address. Override with EMAIL_FROM if it ever changes.
 *
 * IMPORTANT: support@cdsspace.pro must be added and verified as a
 * "Send mail as" address inside the contact.cdsspace@gmail.com account,
 * otherwise Gmail rewrites the From header back to the authenticated account.
 *
 * Set EMAIL_TRANSPORT=smtp|gmail_api|resend to choose the primary delivery
 * route without removing any provider credentials. Other configured routes
 * remain available as failover for immediate transactional messages.
 */
import { createHash } from "crypto";
import nodemailer from "nodemailer";
import { createResendHttpTransport } from "@/lib/resend-transport";
import { createGmailApiTransport, gmailApiCredsFromEnv, verifyGmailApi } from "@/lib/gmail-api-transport";
import { EMAIL_LOGO_CID, emailLogoAttachment } from "@/lib/email-logo";
import { glashQuery } from "@/lib/glashdb/postgres";
import { isUnsubscribed, unsubscribeFooterHtml, unsubscribeFooterText, unsubscribeHeaders, type EmailKind } from "@/lib/email-unsubscribe";

declare global {
  // Reuse a warm HTTPS/SMTP transport for one-off transactional messages.
  // Batch callers still create and own their explicit transport.
  var cdsImmediateEmailTransport: ReturnType<typeof createEmailTransport> | undefined;
  var cdsImmediateEmailTransportMode: "gmail_api" | "resend" | "smtp" | undefined;
}

export const EMAIL_FROM = process.env.EMAIL_FROM || "support@cdsspace.pro";
type EmailMode = "gmail_api" | "resend" | "smtp";

function requestedEmailMode(): EmailMode | null {
  const requested = process.env.EMAIL_TRANSPORT?.trim().toLowerCase();
  return requested === "gmail_api" || requested === "resend" || requested === "smtp"
    ? requested
    : null;
}

function defaultEmailMode(): EmailMode {
  return gmailApiCredsFromEnv()
    ? "gmail_api"
    : process.env.RESEND_API_KEY
      ? "resend"
      : "smtp";
}

/** The explicitly selected transport, or the safest configured default. */
export const EMAIL_MODE: EmailMode = requestedEmailMode() || defaultEmailMode();

/** Build a From header with a display name, e.g. `"CDS Space" <support@cdsspace.pro>`. */
export function emailFrom(displayName: string): string {
  return `"${displayName}" <${EMAIL_FROM}>`;
}

/**
 * Stable Message-ID root for a recipient + notification category. Every email
 * that sets this as its `references`/`inReplyTo` threads into one conversation
 * for that recipient (e.g. their rolling "Taskboard" thread).
 */
export function notificationThreadRoot(recipientEmail: string, category: string): string {
  const hash = createHash("sha1").update(`${recipientEmail.toLowerCase()}|${category}`).digest("hex").slice(0, 16);
  return `<cds-${category}-${hash}@cdsspace.pro>`;
}

/**
 * One inbox conversation per recipient per day (Lagos time).
 *
 * Mail apps only group messages that share a subject and a thread reference,
 * so every notification to a person on the same day gets the same dated
 * subject and points at the same root. The day's emails then open as one
 * thread instead of a row each. Each message keeps its own heading and body.
 */
export function dailyThreadHeaders(recipientEmail: string, now = new Date()) {
  const day = now.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  const label = now.toLocaleDateString("en-GB", {
    timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", year: "numeric",
  });
  const root = notificationThreadRoot(recipientEmail, `day-${day}`);
  return { subject: `CDS Space updates \u00b7 ${label}`, references: root, inReplyTo: root };
}

/**
 * Gmail transport authenticated by the linked account (EMAIL_USER/EMAIL_PASS).
 *
 * The explicit timeouts matter on serverless hosts: without them a blocked/slow
 * SMTP handshake makes `sendMail` hang until the platform kills the function and
 * returns a non-JSON error body. With them, a stalled send throws a catchable
 * error in a few seconds so the route can respond cleanly.
 */
export function createEmailTransport() {
  return createTransportForMode(EMAIL_MODE);
}

export interface SendEmailInput {
  /** One address, or several separated by commas. */
  to: string;
  /**
   * What kind of message this is. Marketing mail carries an unsubscribe link
   * and is never sent to an address that has used one. Transactional mail is
   * the default: an invoice, a code or a password reset is sent because the
   * recipient did something that asks for it, and may not be suppressed.
   */
  kind?: EmailKind;
  /** Copied recipients, shown to everyone (comma separated). */
  cc?: string;
  /** Hidden recipients (comma separated). */
  bcc?: string;
  subject: string;
  html?: string;
  text?: string;
  /** Display name for the From header; the address is always EMAIL_FROM. */
  fromName?: string;
  replyTo?: string;
  /** Reuse an open transport across a batch instead of opening one per email. */
  transporter?: ReturnType<typeof createEmailTransport>;
  /** Optional inline or downloadable attachments supplied by the caller. */
  attachments?: Array<{
    filename: string;
    content: Buffer | string;
    contentType?: string;
    cid?: string;
  }>;
  /**
   * Message threading. Every email sharing the same `references`/`inReplyTo`
   * root groups into ONE conversation in the recipient's inbox (e.g. all
   * Taskboard notifications), while each stays a distinct, timestamped message.
   */
  messageId?: string;
  /** Extra headers for the message, such as List-Unsubscribe. */
  headers?: Record<string, string>;
  references?: string | string[];
  inReplyTo?: string;
  /** Override the Date header - e.g. to reflect the original event time on a resend. */
  date?: Date;
  /**
   * Queue this detailed message for delivery in a stable per-recipient inbox
   * conversation. Every event remains a separate email; the worker adds the
   * standard threading headers. Set EMAIL_NOTIFICATION_QUEUE=off to bypass the
   * queue (EMAIL_DIGEST=off remains supported for older deployments).
   */
  threadCategory?: string;
  /** @deprecated Use threadCategory. */
  digestCategory?: string;
  /** Group into the recipient's conversation for the day. Never for sign-in codes. */
  dailyThread?: boolean;
}

function configuredEmailModes(): EmailMode[] {
  const modes: EmailMode[] = [];
  if (gmailApiCredsFromEnv()) modes.push("gmail_api");
  if (process.env.RESEND_API_KEY) modes.push("resend");
  if (process.env.EMAIL_USER && process.env.EMAIL_PASS) modes.push("smtp");
  return modes.includes(EMAIL_MODE)
    ? [EMAIL_MODE, ...modes.filter((mode) => mode !== EMAIL_MODE)]
    : modes;
}

function createTransportForMode(mode: EmailMode) {
  if (mode === "gmail_api") {
    const credentials = gmailApiCredsFromEnv();
    if (!credentials) throw new Error("Gmail API email is not configured.");
    return createGmailApiTransport(credentials);
  }
  if (mode === "resend") {
    if (!process.env.RESEND_API_KEY) throw new Error("Resend email is not configured.");
    return createResendHttpTransport(process.env.RESEND_API_KEY);
  }

  const port = Number(process.env.EMAIL_PORT || 587);
  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST || "smtp.gmail.com",
    port,
    secure: process.env.EMAIL_SECURE ? process.env.EMAIL_SECURE === "true" : port === 465,
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    pool: true,
    maxConnections: 3,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

function emailErrorMessage(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 300) : "unknown email delivery error";
}

/**
 * Send one email through nodemailer. The primary transport is selected by
 * EMAIL_TRANSPORT when provided; the From address is always EMAIL_FROM.
 */
/**
 * A send must fail rather than hang.
 *
 * A host that blocks outbound SMTP does not refuse the connection, it simply
 * never answers, so a send could hold a request open until the platform killed
 * it. One stalled send then ties up a worker; many of them take the site down.
 */
const EMAIL_SEND_TIMEOUT_MS = Number(process.env.EMAIL_SEND_TIMEOUT_MS || 12_000);

/**
 * How many sends may be in flight at once. Notifications can arrive in bursts
 * (an announcement, a busy thread), and without a ceiling each one opens its
 * own connection, so a slow provider turns a burst into hundreds of waiting
 * sockets on one server.
 */
const EMAIL_MAX_IN_FLIGHT = Number(process.env.EMAIL_MAX_IN_FLIGHT || 4);
let emailInFlight = 0;
const emailQueue: Array<() => void> = [];

async function withSendSlot<T>(run: () => Promise<T>): Promise<T> {
  if (emailInFlight >= EMAIL_MAX_IN_FLIGHT) {
    await new Promise<void>((resolve) => emailQueue.push(resolve));
  }
  emailInFlight += 1;
  try {
    return await run();
  } finally {
    emailInFlight -= 1;
    emailQueue.shift()?.();
  }
}

/**
 * A proposal carries its own PDF and often the company profile too, and those
 * megabytes have to travel before the provider answers. The ceiling therefore
 * grows with the message: a bare notification still fails fast, while a heavy
 * attachment is given roughly ten seconds per megabyte to finish uploading.
 */
function sendTimeoutFor(bytes: number): number {
  return Math.min(120_000, EMAIL_SEND_TIMEOUT_MS + Math.ceil(bytes / 1_000_000) * 10_000);
}

function withSendTimeout<T>(pending: Promise<T>, timeoutMs = EMAIL_SEND_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    pending,
    new Promise<T>((_resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Email send timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
      // Never keep the process alive just for this timer.
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]);
}

export async function sendEmail(input: SendEmailInput): Promise<void> {
  const threadCategory = input.threadCategory || input.digestCategory;

  // Marketing mail answers to the suppression list and must carry a way out.
  // This sits in the one function every sender goes through, so a new caller
  // cannot forget it, and the headers let an inbox show its own button.
  let marketing = input.kind === "marketing" ? { ...input } : null;
  if (marketing) {
    const addresses = String(input.to || "").split(",").map((entry) => entry.trim()).filter(Boolean);
    const allowed: string[] = [];
    for (const address of addresses) {
      if (await isUnsubscribed(address)) {
        console.warn(`[unsubscribe] skipped a marketing email to an address that opted out`);
        continue;
      }
      allowed.push(address);
    }
    // Everyone on it has opted out: there is nobody left to write to.
    if (!allowed.length) return;

    /**
     * Outreach goes to one person at a time.
     *
     * Three addresses on one To line means each reader sees the other two.
     * A proposal that arrives looking circulated reads as a mailshot rather
     * than as a letter, and it hands one company the names of everyone else
     * we are talking to there, which is theirs to share and not ours.
     *
     * Splitting here rather than at each caller also fixes the unsubscribe
     * link, which could only ever be correct for the first name on the list:
     * every other recipient was being given somebody else's. Now each
     * message carries its own.
     *
     * Anyone deliberately copied in rides on the first message only. A copy
     * exists so one person can follow the conversation, and repeating it per
     * recipient puts the same email in their inbox three times.
     */
    if (allowed.length > 1) {
      for (const [index, address] of allowed.entries()) {
        await sendEmail({
          ...input,
          to: address,
          cc: index === 0 ? input.cc : undefined,
          bcc: index === 0 ? input.bcc : undefined,
        });
      }
      return;
    }

    marketing = { ...marketing, to: allowed.join(", ") };
    // One recipient per message, so the link in the footer is theirs.
    const footerFor = allowed[0];
    if (marketing.html && !marketing.html.includes("/api/unsubscribe")) {
      marketing.html = marketing.html.includes("</body>")
        ? marketing.html.replace("</body>", `${unsubscribeFooterHtml(footerFor)}</body>`)
        : `${marketing.html}${unsubscribeFooterHtml(footerFor)}`;
    }
    if (marketing.text && !marketing.text.includes("/api/unsubscribe")) {
      marketing.text = `${marketing.text}${unsubscribeFooterText(footerFor)}`;
    }
    marketing.headers = { ...unsubscribeHeaders(footerFor), ...(marketing.headers || {}) };
    input = marketing;
  }
  // Immediate delivery is the default. The durable queue remains available as
  // an explicit operational choice, but ordinary user-facing messages no
  // longer wait for a later digest/cron worker.
  const queueEnabled = process.env.EMAIL_NOTIFICATION_QUEUE === "on";

  // Threaded notifications are queued so each event can be delivered and
  // retried independently while retaining its full template and action button.
  if (threadCategory && queueEnabled) {
    try {
      const lines = (input.text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const detectedLink = (input.text?.match(/https?:\/\/[^\s<>]+/) || [])[0]?.replace(/[),.;]+$/, "") || null;
      const summary = lines.find((line) => line !== input.subject && line !== detectedLink) || null;
      await glashQuery(
        `insert into public.notification_email_queue
           (recipient_email, category, subject, title, body, link, html, text_body, from_name)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          input.to,
          threadCategory,
          input.subject,
          input.subject,
          summary,
          detectedLink,
          input.html || null,
          input.text || null,
          input.fromName || "CDS Space",
        ],
      );
      return;
    } catch (error) {
      // If queueing fails, fall through and send immediately - never lose a notice.
      console.error("[email-digest] queue failed, sending immediately:", error);
    }
  }

  const from = emailFrom(input.fromName || "CDS Space");
  // Attach the branded logo inline only when the html references its cid (i.e.
  // it went through brandedEmailHtml), so plain emails stay lightweight.
  const attachments = [
    ...(input.html?.includes(`cid:${EMAIL_LOGO_CID}`) ? [emailLogoAttachment()] : []),
    ...(input.attachments || []),
  ];
  const attachmentBytes = attachments.reduce((total, attachment) => {
    const content = (attachment as { content?: Buffer | string }).content;
    if (!content) return total;
    return total + (Buffer.isBuffer(content) ? content.length : Buffer.byteLength(String(content)));
  }, 0);
  const sendTimeoutMs = sendTimeoutFor(attachmentBytes);
  const daily = input.dailyThread ? dailyThreadHeaders(input.to) : null;
  const mail = {
    from,
    to: input.to,
    cc: input.cc || undefined,
    bcc: input.bcc || undefined,
    subject: daily?.subject ?? input.subject,
    html: input.html,
    text: input.text,
    replyTo: input.replyTo,
    attachments: attachments.length ? attachments : undefined,
    messageId: input.messageId,
    references: daily?.references ?? input.references,
    inReplyTo: daily?.inReplyTo ?? input.inReplyTo,
    headers: input.headers,
    date: input.date,
  };

  // Batch callers explicitly own their transport and its lifecycle. Preserve
  // that behaviour rather than retrying through an unrelated provider.
  if (input.transporter) {
    await withSendSlot(() => withSendTimeout(input.transporter!.sendMail(mail), sendTimeoutMs));
    return;
  }

  const configuredModes = configuredEmailModes();
  if (!configuredModes.length) {
    throw new Error("Email is not configured.");
  }

  // A Gmail refresh token can expire or lose its send scope, and a provider
  // can have a temporary outage. Transactional mail must not become a
  // single-provider failure: try every independently configured channel in a
  // deterministic order, while keeping the last successful transport warm.
  const cachedMode = globalThis.cdsImmediateEmailTransportMode;
  const modes = cachedMode && configuredModes.includes(cachedMode)
    ? [cachedMode, ...configuredModes.filter((mode) => mode !== cachedMode)]
    : configuredModes;
  const failures: string[] = [];

  for (const mode of modes) {
    const isCached = mode === globalThis.cdsImmediateEmailTransportMode
      && !!globalThis.cdsImmediateEmailTransport;
    const transporter = isCached
      ? globalThis.cdsImmediateEmailTransport!
      : createTransportForMode(mode);
    try {
      await withSendSlot(() => withSendTimeout(transporter.sendMail(mail), sendTimeoutMs));
      globalThis.cdsImmediateEmailTransport = transporter;
      globalThis.cdsImmediateEmailTransportMode = mode;
      return;
    } catch (error) {
      failures.push(`${mode}: ${emailErrorMessage(error)}`);
      console.error(`[email] ${mode} delivery failed; trying the next configured transport.`, error);
      if (isCached) {
        globalThis.cdsImmediateEmailTransport = undefined;
        globalThis.cdsImmediateEmailTransportMode = undefined;
      }
      try {
        transporter.close();
      } catch {
        // Custom HTTPS transports do not always expose a meaningful close.
      }
    }
  }

  // Nothing got through. Keep the message rather than losing it: the queue
  // worker retries it, and the failure is then visible in the backlog instead
  // of disappearing into a log line nobody reads.
  const reason = `Email delivery failed through every configured transport (${failures.join("; ")}).`;
  await glashQuery(
    `insert into public.notification_email_queue
       (recipient_email, category, subject, title, body, link, html, text_body, from_name, last_error)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      String(input.to),
      threadCategory || "system",
      input.subject,
      input.subject,
      null,
      null,
      input.html || null,
      input.text || null,
      input.fromName || "CDS Space",
      reason.slice(0, 1000),
    ],
  ).catch((queueError) => {
    console.error("[email] could not keep the failed message for retry", queueError);
    return [];
  });
  throw new Error(reason);
}

/**
 * Confirm the transport is usable before a bulk send, so failures return a
 * clear message instead of hanging. Resend: just needs the key. SMTP: verify
 * the connection/credentials (pass a transporter to verify + reuse it).
 * Returns null when OK, or an error string.
 */
/**
 * Warns when the address we send as is not the account we send from.
 *
 * A message leaving a Gmail account but claiming to come from cdsspace.pro
 * fails SPF, carries no DKIM signature for that domain, and is quietly
 * filtered by any serious mail gateway. Our side still reports a clean send,
 * which is the worst kind of failure: a proposal marked sent that nobody ever
 * received. This names the mismatch so it can be fixed in DNS or in the
 * mailbox, rather than being discovered weeks later through silence.
 */
export function emailSenderAlignmentWarning(): string | null {
  const from = String(EMAIL_FROM).trim().toLowerCase();
  const account = String(process.env.EMAIL_USER || "").trim().toLowerCase();
  const fromDomain = from.includes("@") ? from.split("@").pop() || "" : from;
  const accountDomain = account.includes("@") ? account.split("@").pop() || "" : "";
  if (!fromDomain) return null;
  // Resend refuses to send for a domain until it is verified there, so a
  // Resend route is aligned by construction.
  if (EMAIL_MODE === "resend") return null;
  // The Gmail API is no more aligned than Gmail's SMTP: both leave the
  // message with the account's own envelope sender and DKIM signature, so an
  // address on another domain still fails DMARC alignment. Only a mailbox on
  // the sending domain fixes it.
  if (!accountDomain) {
    return `No sending mailbox is configured, so mail addressed as ${fromDomain} cannot be authenticated for that domain.`;
  }
  if (accountDomain === fromDomain) return null;
  return `Mail is sent through a ${accountDomain} mailbox but addressed as ${fromDomain}. ${fromDomain}'s own mail host signs for that domain; a ${accountDomain} account does not, so these messages fail DMARC alignment and gateways such as Proofpoint, Microsoft and Google filter them without bouncing, which makes a send look successful when it never arrived. Point EMAIL_USER, EMAIL_PASS and EMAIL_HOST at the ${fromDomain} mailbox to resolve it.`;
}

export async function verifyEmailDeliveryReady(): Promise<string | null> {
  const modes = configuredEmailModes();
  if (!modes.length) return "Email is not configured.";
  const failures: string[] = [];
  for (const mode of modes) {
    if (mode === "gmail_api") {
      const credentials = gmailApiCredsFromEnv();
      const error = credentials ? await verifyGmailApi(credentials) : "Gmail API email is not configured.";
      if (!error) return null;
      failures.push(error);
      continue;
    }
    if (mode === "resend") {
      if (process.env.RESEND_API_KEY) return null;
      failures.push("Resend email is selected but not configured.");
      continue;
    }
    const transport = createTransportForMode("smtp");
    try {
      await transport.verify();
      return null;
    } catch (e) {
      failures.push(`SMTP connection failed: ${e instanceof Error ? e.message : "unknown error"}`);
    } finally {
      transport.close();
    }
  }
  return `Email could not be sent through any configured route. ${failures.join(" ")}`;
}

export async function verifyEmailReady(
  transporter?: ReturnType<typeof createEmailTransport>,
): Promise<string | null> {
  if (transporter) {
    const gmail = gmailApiCredsFromEnv();
    if (EMAIL_MODE === "gmail_api" && gmail) return verifyGmailApi(gmail);
    if (EMAIL_MODE === "resend") return null;
    try {
      await transporter.verify();
      return null;
    } catch (e) {
      return `Email server connection failed: ${e instanceof Error ? e.message : "unknown error"}`;
    }
  }

  // Health checks must validate the selected primary route. Testing any
  // available fallback can otherwise report SMTP as healthy while the host is
  // silently blocking every SMTP port.
  if (EMAIL_MODE === "gmail_api") {
    const gmail = gmailApiCredsFromEnv();
    if (!gmail) return "Gmail API email is selected but not configured.";
    return verifyGmailApi(gmail);
  }
  if (EMAIL_MODE === "resend") {
    return process.env.RESEND_API_KEY ? null : "Resend email is selected but not configured.";
  }

  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
    return "SMTP email is selected but EMAIL_USER or EMAIL_PASS is missing.";
  }
  const t = createTransportForMode("smtp");
  try {
    await t.verify();
    return null;
  } catch (e) {
    return `Email server connection failed: ${e instanceof Error ? e.message : "unknown error"}`;
  } finally {
    t.close();
  }
}
