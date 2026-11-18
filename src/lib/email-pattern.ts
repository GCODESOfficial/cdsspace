/**
 * Working out the shape a company's addresses take.
 *
 * Most companies we write to in this market run their mail on Google
 * Workspace or Microsoft 365, and both accept every address at the door by
 * design. Asking their servers whether a mailbox exists returns yes for
 * anything, so the SMTP check that works elsewhere tells us nothing at all
 * there. That covers a large share of the list, and leaving it at
 * "unconfirmed" would make the finder useless for exactly the companies worth
 * writing to.
 *
 * There is a better question to ask of those domains, and it does not need the
 * mail server. A company picks one format and uses it for everybody: if
 * ada.obi@acme.com is real, then the finance director is almost certainly
 * tunde.bello@acme.com rather than tbello@. So when any address at the domain
 * belongs to a named person, the format is read off it, and the other people's
 * addresses are built in that same format.
 *
 * That is an inference, not a confirmation, and it is reported as one. But it
 * is an inference with a reason attached that a person can check in a second,
 * which is worth far more than nine shapes of the same name with nothing to
 * choose between them.
 */

/** The address formats a company realistically uses. */
export type AddressFormat =
  | "first.last"
  | "firstlast"
  | "flast"
  | "first"
  | "first_last"
  | "f.last"
  | "last.first"
  | "lastf"
  | "firstl";

export type LearnedPattern = {
  format: AddressFormat;
  /** The real address the format was read from. */
  evidence: string;
  /** Whose address it was. */
  person: string;
};

function asciiName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const TITLES = ["mr", "mrs", "ms", "dr", "prof", "engr", "sir", "chief", "barr", "arc"];

export function splitName(fullName: string): { first: string; last: string } | null {
  const parts = asciiName(fullName).split(" ").filter((part) => part.length > 1 && !TITLES.includes(part));
  if (parts.length < 2) return null;
  return { first: parts[0], last: parts[parts.length - 1] };
}

/** Builds the local part for one person in a given format. */
export function localPartFor(format: AddressFormat, first: string, last: string): string {
  switch (format) {
    case "first.last": return `${first}.${last}`;
    case "firstlast": return `${first}${last}`;
    case "flast": return `${first[0]}${last}`;
    case "first": return first;
    case "first_last": return `${first}_${last}`;
    case "f.last": return `${first[0]}.${last}`;
    case "last.first": return `${last}.${first}`;
    case "lastf": return `${last}${first[0]}`;
    case "firstl": return `${first}${last[0]}`;
  }
}

/**
 * Reads the company's format off an address that belongs to someone we can
 * name.
 *
 * Only an address matched to a known person proves anything: info@ or
 * sales@ say nothing about how people's addresses are built, and a match
 * against a name we are only guessing at would be circular.
 */
export function learnPattern(input: {
  domain: string;
  /** Addresses known to be real at this domain. */
  knownAddresses: string[];
  /** People known to work there. */
  people: Array<{ fullName: string }>;
}): LearnedPattern | null {
  const domain = input.domain.toLowerCase();
  const formats: AddressFormat[] = [
    "first.last", "firstlast", "flast", "f.last", "first_last", "last.first", "lastf", "firstl", "first",
  ];

  for (const address of input.knownAddresses) {
    const value = String(address || "").trim().toLowerCase();
    if (!value.endsWith(`@${domain}`)) continue;
    const local = value.slice(0, value.lastIndexOf("@"));
    for (const person of input.people) {
      const parts = splitName(person.fullName);
      if (!parts) continue;
      for (const format of formats) {
        // "first" alone matches too easily to prove a format on its own, so it
        // is only accepted when nothing more specific matched.
        if (format === "first" && local !== parts.first) continue;
        if (localPartFor(format, parts.first, parts.last) === local) {
          return { format, evidence: value, person: person.fullName };
        }
      }
    }
  }
  return null;
}

/**
 * What a provider's acceptance is worth.
 *
 * Reported so the person reading the result knows why nothing was confirmed,
 * rather than assuming the search failed.
 */
export function providerNote(host: string): string {
  const name = /google|aspmx/i.test(host) ? "Google Workspace"
    : /outlook|protection\.outlook/i.test(host) ? "Microsoft 365"
      : /pphosted|proofpoint/i.test(host) ? "Proofpoint"
        : /mimecast/i.test(host) ? "Mimecast"
          : /barracuda/i.test(host) ? "Barracuda"
            : "";
  if (!name) return "";
  return `${name} accepts every address at the door, so no mailbox here can be confirmed by asking.`;
}
