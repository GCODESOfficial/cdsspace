/**
 * The addresses a company probably has, before any of them is believed.
 *
 * Reading a company's pages finds the addresses it chose to publish, which is
 * usually one shared mailbox and sometimes none at all. The address that gets
 * a reply is often the one nobody puts on a website: the founder, the
 * marketing lead, the person whose name appears in a press release.
 *
 * So this builds the list a person would try. Two kinds: the shared mailboxes
 * almost every company has, and the patterns a named person's address follows
 * at their own domain. Both are guesses, and this module is careful to call
 * them that. Nothing here may be presented as an address we found. Each one
 * has to be put to the company's own mail server first, which is what
 * email-verify.ts does.
 */

import { localPartFor, type LearnedPattern } from "@/lib/email-pattern";

/**
 * The shared mailboxes worth trying, best first.
 *
 * Ordered by how likely a reply is rather than how likely the mailbox exists:
 * info@ exists almost everywhere and is read by nobody in particular, while
 * a smaller company's md@ reaches a decision maker directly.
 */
export const ROLE_MAILBOXES = [
  // Read by someone whose job is to answer strangers.
  "hello", "info", "contact", "enquiries", "enquiry", "office", "admin",
  // Commercial, which is who wants to hear from an agency.
  "sales", "business", "partnerships", "marketing", "press",
  // The people who decide, at a company small enough to publish them.
  "ceo", "md", "director", "investor",
  // Service desks, which at least reach a human who can forward it.
  "support", "customerservice", "team",
  // Hiring, which is often the only monitored inbox at a company that does
  // not sell to the public.
  "hr", "hrd", "hrdept", "recruit", "careers", "jobs",
] as const;

/** A person we know works there, for building their likely address. */
export type NamedPerson = { fullName: string; jobTitle?: string | null };

export type Candidate = {
  email: string;
  /** Why this address was tried, shown to whoever reviews the result. */
  basis: string;
  /** A shared mailbox, or one person's address. */
  kind: "role" | "person";
  /** The person it was built from, when it was built from one. */
  person?: string;
  /**
   * Built in the format this company is known to use, read off a real address
   * belonging to someone we can name. Not a confirmation, but a reason.
   */
  matchesHouseStyle?: boolean;
};

/** Strips a name down to the letters an address can be built from. */
function asciiName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The parts of a name worth using.
 *
 * Titles and honorifics are dropped, because "dr.olu.adeyemi@" is nobody's
 * address, and a middle name is left out of the patterns: a company that uses
 * one is rare enough that guessing it wastes a probe.
 */
function nameParts(fullName: string): { first: string; last: string } | null {
  const cleaned = asciiName(fullName)
    .split(" ")
    .filter((part) => part.length > 1 && !["mr", "mrs", "ms", "dr", "prof", "engr", "sir", "chief", "barr", "arc"].includes(part));
  if (cleaned.length < 2) return null;
  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  if (!first || !last) return null;
  return { first, last };
}

/** Every shape a company might use for one person's address. */
function personPatterns(first: string, last: string): string[] {
  const f = first[0];
  const l = last[0];
  return [
    `${first}.${last}`,
    `${first}${last}`,
    `${f}${last}`,
    `${first}`,
    `${first}_${last}`,
    `${f}.${last}`,
    `${last}.${first}`,
    `${last}${f}`,
    `${first}${l}`,
  ];
}

/** Whether a domain is one we should be building addresses at. */
export function usableDomain(value: string | null | undefined): string {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "";
  const host = raw
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split("?")[0]
    .replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return "";
  // A free mailbox provider is not a company domain: guessing info@gmail.com
  // writes to a stranger.
  const free = ["gmail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "aol.com", "icloud.com", "protonmail.com", "mail.com", "googlemail.com", "yandex.com", "zoho.com"];
  if (free.includes(host)) return "";
  // Names that only resolve inside a network, including the one a cloud
  // metadata service answers on. Nothing public ends in these, so refusing
  // them costs nothing and closes a way to make the server talk to itself.
  const internal = [".internal", ".local", ".localhost", ".lan", ".home", ".corp", ".intranet", ".test", ".invalid", ".example", ".localdomain"];
  if (internal.some((suffix) => host.endsWith(suffix))) return "";
  return host;
}

/**
 * Builds the list to try, in the order to try it.
 *
 * People come first. A named person's address is worth more than a shared
 * mailbox, both because it reaches someone who can decide and because a reply
 * from a person is what the first email is for.
 */
export function buildCandidates(input: {
  domain: string;
  people?: NamedPerson[];
  /** Addresses already known, so a probe is not spent confirming them. */
  known?: string[];
  limit?: number;
  /**
   * The format this company is known to use, when it could be read off a real
   * address. Addresses in that format are put first and marked, which is the
   * only useful signal available on a domain whose mail server confirms
   * nothing.
   */
  housePattern?: LearnedPattern | null;
}): Candidate[] {
  const domain = usableDomain(input.domain);
  if (!domain) return [];

  const known = new Set((input.known || []).map((value) => String(value || "").trim().toLowerCase()));
  const seen = new Set<string>();
  const candidates: Candidate[] = [];

  const add = (local: string, basis: string, kind: Candidate["kind"], person?: string, matchesHouseStyle = false) => {
    const email = `${local}@${domain}`.toLowerCase();
    if (seen.has(email) || known.has(email)) return;
    seen.add(email);
    candidates.push({ email, basis, kind, ...(person ? { person } : {}), ...(matchesHouseStyle ? { matchesHouseStyle: true } : {}) });
  };

  const house = input.housePattern || null;

  // The company's own format first, for every person, before any other shape
  // of anybody's name. On a domain that confirms nothing this ordering is the
  // whole answer: one address per person, each with a reason.
  if (house) {
    for (const person of input.people || []) {
      const parts = nameParts(person.fullName);
      if (!parts) continue;
      add(
        localPartFor(house.format, parts.first, parts.last),
        `${person.fullName}${person.jobTitle ? `, ${person.jobTitle}` : ""}, in the format this company uses (${house.evidence} is ${house.person})`,
        "person",
        person.fullName,
        true,
      );
    }
  }

  for (const person of input.people || []) {
    const parts = nameParts(person.fullName);
    if (!parts) continue;
    for (const pattern of personPatterns(parts.first, parts.last)) {
      add(
        pattern,
        `A likely address for ${person.fullName}${person.jobTitle ? `, ${person.jobTitle}` : ""}`,
        "person",
        person.fullName,
      );
    }
  }

  for (const role of ROLE_MAILBOXES) {
    add(role, "A shared mailbox most companies have", "role");
  }

  const limit = Math.min(Math.max(Number(input.limit) || 60, 1), 200);
  return candidates.slice(0, limit);
}
