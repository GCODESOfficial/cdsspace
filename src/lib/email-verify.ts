/**
 * Asking a company's own mail server whether an address exists.
 *
 * A guessed address is worth nothing until something confirms it. The only
 * thing that can is the server that would receive the mail, so this asks it
 * the same question a sending server asks: it opens an SMTP conversation and
 * offers the address, then hangs up before any message is sent. Nothing is
 * delivered and the recipient never sees it.
 *
 * The answer is often "maybe", and saying so is the whole point of this file.
 * Many domains accept every address at the door and bounce later, which is a
 * catch-all. We detect those by first offering an address that cannot exist:
 * if the server accepts that too, its acceptance means nothing and every
 * address on that domain is reported as unknown rather than valid. A finder
 * that reports a catch-all domain's guesses as confirmed is worse than no
 * finder, because it produces a list that looks checked and is not.
 *
 * Providers that never answer honestly at the door, Google and Microsoft among
 * them, are not probed at all. They accept everything and the probe only
 * wastes time and reputation.
 */
import "server-only";

import net, { Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";

export type VerdictState =
  /** The server said this mailbox exists. */
  | "valid"
  /** The server said it does not. */
  | "invalid"
  /** The domain accepts everything, or the server would not say. */
  | "unknown";

export type Verdict = {
  email: string;
  state: VerdictState;
  /** What the server actually said, so a person can judge it. */
  detail: string;
};

/** The address we send from when asking. A real mailbox, never a fake one. */
const PROBE_FROM = process.env.EMAIL_VERIFY_FROM
  || process.env.EMAIL_FROM
  || "support@cdsspace.pro";

const RAW_HELO = process.env.EMAIL_VERIFY_HELO
  || (process.env.NEXT_PUBLIC_SITE_URL || "cdsspace.pro").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
// Same line-protocol rule as the address: a stray newline in a configured
// value would be an injected command.
const PROBE_HELO = /^[A-Za-z0-9.-]+$/.test(RAW_HELO) ? RAW_HELO : "cdsspace.pro";

/**
 * An address safe to put inside an SMTP command.
 *
 * No spaces, no angle brackets and above all no carriage return or line feed:
 * SMTP is a line protocol, so a newline inside an address ends the command and
 * turns the rest into another one.
 */
const SAFE_ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** How long one conversation may take before it is abandoned. */
const SOCKET_TIMEOUT_MS = 7000;

/**
 * Providers whose servers accept any address at the door.
 *
 * Probing them tells us nothing and costs reputation, so their domains are
 * reported as unknown without a connection being made.
 */
const ALWAYS_ACCEPTS = [
  /\.google\.com\.?$/i, /\bgoogle\b/i, /\baspmx\b/i,
  /\.outlook\.com\.?$/i, /\bprotection\.outlook\b/i,
  /\.pphosted\.com\.?$/i, /\bmimecast\b/i, /\bbarracuda\b/i,
];

/**
 * An address inside the machine or the network it sits on.
 *
 * MX records are controlled by whoever owns the domain, so a domain we were
 * asked about can point its mail server at 127.0.0.1 or at a cloud metadata
 * address and have us open the connection on its behalf. The page reader
 * already refuses these; the mail check has to refuse them too, or it is the
 * way in that the page reader closed.
 */
function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (net.isIPv6(address)) {
    const ip = address.toLowerCase();
    return ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80:");
  }
  // Not an address we can judge, so not one we will connect to.
  return true;
}

/**
 * The address to connect to, once it is known to be a public one.
 *
 * Returning the address rather than a yes answers the gap between checking
 * and connecting: resolving the name here and letting the socket resolve it
 * again leaves a window where a domain owner serving a one-second record can
 * answer publicly for the check and privately for the connection. The
 * hostname still goes into the SMTP conversation, which is all the server
 * needs; only the destination is pinned.
 */
async function publicAddressFor(host: string): Promise<string | null> {
  if (net.isIP(host)) return isPrivateAddress(host) ? null : host;
  try {
    const addresses = await dns.lookup(host, { all: true });
    if (!addresses.length) return null;
    if (addresses.some((entry) => isPrivateAddress(entry.address))) return null;
    return addresses[0].address;
  } catch {
    return null;
  }
}

export type DomainMail = { host: string; alwaysAccepts: boolean } | null;

/** The mail server for a domain, if it has one. */
export async function mailHostFor(domain: string): Promise<DomainMail> {
  try {
    const records = await dns.resolveMx(domain);
    if (!records.length) return null;
    const best = records.sort((a, b) => a.priority - b.priority)[0];
    const host = best.exchange.replace(/\.$/, "");
    return { host, alwaysAccepts: ALWAYS_ACCEPTS.some((pattern) => pattern.test(host)) };
  } catch {
    return null;
  }
}

type Conversation = {
  ask: (address: string) => Promise<{ code: number; text: string }>;
  close: () => void;
};

/** Opens one SMTP conversation and keeps it open for several questions. */
async function openConversation(host: string, address: string): Promise<Conversation | null> {
  return new Promise((resolve) => {
    const socket = new Socket();
    let buffer = "";
    let waiting: ((reply: { code: number; text: string }) => void) | null = null;
    let settled = false;

    const finish = (value: Conversation | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    socket.setTimeout(SOCKET_TIMEOUT_MS);
    socket.on("timeout", () => { socket.destroy(); finish(null); });
    socket.on("error", () => { socket.destroy(); finish(null); });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      // A reply ends with a line whose fourth character is a space.
      const lines = buffer.split(/\r?\n/);
      const last = lines.filter(Boolean).pop() || "";
      if (!/^\d{3} /.test(last)) return;
      const reply = { code: Number(last.slice(0, 3)), text: buffer.trim() };
      buffer = "";
      const listener = waiting;
      waiting = null;
      listener?.(reply);
    });

    const say = (line: string) => new Promise<{ code: number; text: string }>((answer) => {
      waiting = answer;
      socket.write(`${line}\r\n`);
    });

    const greet = new Promise<{ code: number; text: string }>((answer) => { waiting = answer; });

    // Connect to the address that was vetted, not to the name again.
    socket.connect(25, address, async () => {
      try {
        const hello = await greet;
        if (hello.code >= 400) { socket.destroy(); finish(null); return; }
        const helo = await say(`EHLO ${PROBE_HELO}`);
        if (helo.code >= 400) { socket.destroy(); finish(null); return; }
        const from = await say(`MAIL FROM:<${PROBE_FROM}>`);
        if (from.code >= 400) { socket.destroy(); finish(null); return; }
        finish({
          ask: (address: string) => {
            // SMTP is a line protocol: a carriage return inside an address
            // ends the command and whatever follows is read as the next one.
            // Everything reaching here today is built internally, and this is
            // what keeps that from being load-bearing.
            if (!SAFE_ADDRESS.test(address)) {
              return Promise.resolve({ code: 599, text: "Refused: unsafe address." });
            }
            return say(`RCPT TO:<${address}>`);
          },
          close: () => { try { socket.write("QUIT\r\n"); } catch { /* already gone */ } socket.destroy(); },
        });
      } catch {
        socket.destroy();
        finish(null);
      }
    });
  });
}

/**
 * Puts each address to the domain's mail server.
 *
 * One connection is used for all of them, because opening a connection per
 * address is what makes a server treat the caller as an attacker.
 */
export async function verifyAddresses(input: {
  domain: string;
  emails: string[];
  limit?: number;
}): Promise<{ verdicts: Verdict[]; catchAll: boolean; checked: boolean; note: string }> {
  const emails = Array.from(new Set(
    input.emails
      .map((value) => String(value || "").trim().toLowerCase())
      .filter((value) => SAFE_ADDRESS.test(value)),
  )).slice(0, Math.min(Math.max(Number(input.limit) || 40, 1), 100));
  const unknownAll = (note: string) => ({
    verdicts: emails.map((email) => ({ email, state: "unknown" as const, detail: note })),
    catchAll: false,
    checked: false,
    note,
  });

  if (!emails.length) return { verdicts: [], catchAll: false, checked: false, note: "Nothing to check." };

  const mail = await mailHostFor(input.domain);
  if (!mail) return unknownAll("This domain has no mail server, so nothing could be checked.");
  if (mail.alwaysAccepts) {
    return unknownAll("This domain is hosted by a provider that accepts every address at the door, so a check here proves nothing.");
  }

  // The domain owner chooses this host, so where it points is checked before
  // anything is opened, and the checked address is what gets connected to.
  const address = await publicAddressFor(mail.host);
  if (!address) {
    return unknownAll("This domain's mail server does not resolve to a public address, so it was not contacted.");
  }

  const conversation = await openConversation(mail.host, address);
  if (!conversation) return unknownAll("The mail server did not accept a connection, so nothing could be checked.");

  try {
    // An address that cannot exist. If this is accepted, the domain takes
    // everything and no answer about it means anything.
    const canary = `cds-check-${randomBytes(6).toString("hex")}@${input.domain}`;
    const canaryReply = await conversation.ask(canary);
    if (canaryReply.code < 300) {
      conversation.close();
      return {
        verdicts: emails.map((email) => ({
          email,
          state: "unknown" as const,
          detail: "This domain accepts any address, so it cannot confirm which mailboxes are real.",
        })),
        catchAll: true,
        checked: true,
        note: "The domain accepts every address, so these are still guesses.",
      };
    }

    const verdicts: Verdict[] = [];
    for (const email of emails) {
      try {
        const reply = await conversation.ask(email);
        if (reply.code < 300) {
          verdicts.push({ email, state: "valid", detail: "The mail server accepted this address." });
        } else if (reply.code >= 500) {
          verdicts.push({ email, state: "invalid", detail: `The mail server rejected it (${reply.code}).` });
        } else {
          // 4xx is "not now", which says nothing about the mailbox.
          verdicts.push({ email, state: "unknown", detail: `The mail server would not say (${reply.code}).` });
        }
      } catch {
        verdicts.push({ email, state: "unknown", detail: "The connection ended before this one was checked." });
      }
    }
    conversation.close();
    return { verdicts, catchAll: false, checked: true, note: "Checked against the company's own mail server." };
  } catch {
    conversation.close();
    return unknownAll("The check could not be completed.");
  }
}
