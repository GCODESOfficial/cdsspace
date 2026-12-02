import "server-only";

import { buildCandidates, usableDomain, type Candidate, type NamedPerson } from "@/lib/email-candidates";
import { learnPattern, providerNote } from "@/lib/email-pattern";
import { mailHostFor, verifyAddresses } from "@/lib/email-verify";

/**
 * Turning what we know about a company into addresses worth trying.
 *
 * Two routes to the same answer, chosen by what the domain allows.
 *
 * Where the mail server answers honestly, each address is put to it and the
 * result is a confirmation or a rejection.
 *
 * Where it accepts everything, which is every Google Workspace and Microsoft
 * 365 domain and therefore most of the companies on this list, asking is
 * pointless. There the company's own format is read off a real address
 * belonging to someone we can name, and each person's address is built in that
 * format. It is an inference, reported as one, with the address it was read
 * from attached so a person can judge it in a second.
 */
export type ResolvedGuess = Candidate & {
  state: "valid" | "unknown";
  detail: string;
};

export type GuessReport = {
  guesses: ResolvedGuess[];
  note: string;
  /** How the answer was reached, so the UI can say so plainly. */
  basis: "mail-server" | "house-style" | "none";
};

export async function resolveLikelyAddresses(input: {
  domain: string;
  people: NamedPerson[];
  /** Addresses already known to be real at this domain. */
  known: string[];
  limit?: number;
}): Promise<GuessReport> {
  const domain = usableDomain(input.domain);
  if (!domain) return { guesses: [], note: "", basis: "none" };

  const mail = await mailHostFor(domain);
  const alwaysAccepts = Boolean(mail?.alwaysAccepts);

  // Only an address matched to a person proves a format, so this is tried
  // whichever route is taken: it improves the ordering even when the server
  // will answer.
  const house = learnPattern({
    domain,
    knownAddresses: input.known,
    people: input.people.map((person) => ({ fullName: person.fullName })),
  });

  const candidates = buildCandidates({
    domain,
    people: input.people,
    known: input.known,
    housePattern: house,
    limit: input.limit || 48,
  });
  if (!candidates.length) return { guesses: [], note: "", basis: "none" };

  // A domain that confirms nothing: answer from the company's own format
  // instead of asking a question with a known answer.
  if (alwaysAccepts || !mail) {
    const why = mail ? providerNote(mail.host) : "This domain has no mail server we can ask.";
    const ranked = candidates
      .filter((candidate) => (house ? candidate.matchesHouseStyle || candidate.kind === "role" : true))
      .slice(0, 24)
      .map((candidate) => ({
        ...candidate,
        state: "unknown" as const,
        detail: candidate.matchesHouseStyle
          ? "Built in the format this company is known to use."
          : "A shared mailbox most companies have.",
      }));
    return {
      guesses: ranked,
      note: house
        ? `${why} This company writes addresses as ${house.format.replace(/[._]/g, (match) => match)}, read from ${house.evidence}, so these follow that.`
        : `${why} Without a real address at this domain to read the format from, these are the usual mailboxes only.`,
      basis: house ? "house-style" : "none",
    };
  }

  const checked = await verifyAddresses({
    domain,
    emails: candidates.map((candidate) => candidate.email),
    limit: input.limit || 48,
  });
  const byEmail = new Map(checked.verdicts.map((verdict) => [verdict.email, verdict]));
  const guesses = candidates
    .map((candidate) => {
      const verdict = byEmail.get(candidate.email);
      return {
        ...candidate,
        state: (verdict?.state === "valid" ? "valid" : verdict?.state === "invalid" ? "invalid" : "unknown") as "valid" | "unknown" | "invalid",
        detail: verdict?.detail || "Not checked.",
      };
    })
    .filter((candidate): candidate is ResolvedGuess => candidate.state !== "invalid")
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === "valid" ? -1 : 1;
      if (Boolean(a.matchesHouseStyle) !== Boolean(b.matchesHouseStyle)) return a.matchesHouseStyle ? -1 : 1;
      return 0;
    })
    .slice(0, 24);

  return {
    guesses,
    note: checked.catchAll
      ? "This domain accepts any address, so none of these could be confirmed."
      : checked.note,
    basis: checked.checked && !checked.catchAll ? "mail-server" : house ? "house-style" : "none",
  };
}
