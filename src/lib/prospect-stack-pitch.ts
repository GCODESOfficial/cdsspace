/**
 * The rebuild argument, written once and used everywhere.
 *
 * When our own checker reads a company's website as PHP, that is work we can
 * quote for: moving the site onto a modern, strongly typed server such as
 * NestJS. The first email and the proposal both have to make that point, and
 * make it the same way, so both read it from here.
 *
 * The tone is deliberate. PHP is a capable language that runs a large share of
 * the web, and the company reading this chose it, or paid someone who did.
 * Condemning it insults the reader and invites an argument we would lose. What
 * we raise instead is the duty of care that comes with it, and we raise it the
 * way a colleague would: here is something that happened, here is what it asks
 * of you this week, and here is the longer-term option if you want it.
 *
 * No server imports: the admin page shows the same sentences it sends.
 */

/**
 * The advisory the copy refers to.
 *
 * Kept as data with its date attached because it will age. When a newer
 * advisory matters more than this one, replace this block and every email and
 * proposal follows. Nothing else needs touching.
 */
export const PHP_ADVISORY = {
  published: "2026-10-21",
  authority: "the UK National Cyber Security Centre",
  summary: "a critical issue that could let an attacker run commands on the server, affecting every version of PHP rather than only the older ones",
  identifiers: "CVE-2026-109618 and CVE-2026-109619",
  url: "https://www.ncsc.gov.uk/news/critical-security-issue-affecting-php",
  /** The fix exists, which is the part that makes this useful rather than alarming. */
  remedy: "PHP has released a fix, so the action is to update to the latest version, including any product that bundles PHP",
} as const;

export type StackPitchInput = {
  website_stack?: string | null;
  website_stack_platform?: string | null;
  website_stack_confidence?: string | null;
};

export type StackPitch = {
  /** A few words for a chip or a list item. */
  headline: string;
  /** One or two sentences for the first email, in plain language, no links. */
  emailPoint: string;
  /** The fuller case for a proposal, where the citation belongs. */
  proposalPoint: string;
};

/**
 * The rebuild point for this company, or null when the site is not PHP or we
 * are not sure enough to say so. A reading of "likely" rests on a single link
 * and never reaches a client.
 */
/**
 * How to refer to the advisory's date in prose.
 *
 * "A few days ago" is the right phrase this week and the wrong one next
 * quarter, and nobody will remember to come back and edit it, so it is worked
 * out from the date rather than written into the sentence.
 */
function advisoryWhen(now = new Date()): string {
  const published = new Date(`${PHP_ADVISORY.published}T00:00:00Z`);
  const days = Math.floor((now.getTime() - published.getTime()) / 86_400_000);
  if (days <= 10) return "a few days ago";
  if (days <= 45) return "last month";
  return published.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function stackPitch(company: StackPitchInput): StackPitch | null {
  if (company.website_stack !== "php") return null;
  if (company.website_stack_confidence !== "confirmed") return null;

  const platform = String(company.website_stack_platform || "").trim();
  const named = platform ? `${platform}, which runs on PHP` : "PHP";
  const headline = platform ? `Website built on ${platform} (PHP)` : "Website built on PHP";

  // Help first, offer second. The useful thing we can tell them this week is
  // that an update exists and is worth applying, whoever ends up doing it.
  const emailPoint = [
    `Their site runs on ${named}, which is a sound choice and runs a great deal of the web.`,
    `The reason it is worth mentioning is that a critical issue was published ${advisoryWhen()} affecting every version of it, not only the older ones, and a fix is already out.`,
    "So the immediate point is practical: it is worth making sure whoever looks after the site has applied it.",
    "Longer term, and only if they want it, we rebuild sites like this on a modern, strongly typed system that needs far less of this attention, keeping their design and content exactly as they are.",
  ].join(" ");

  const proposalPoint = [
    `Website platform and security: ${named}.`,
    `PHP is a capable, widely used language, and nothing here is a criticism of the choice or of whoever built the site. The timing is simply worth acting on: on ${PHP_ADVISORY.published}, ${PHP_ADVISORY.authority} published ${PHP_ADVISORY.summary} (${PHP_ADVISORY.identifiers}, ${PHP_ADVISORY.url}). ${PHP_ADVISORY.remedy}.`,
    platform
      ? `The first recommendation is therefore immediate and costs nothing from us: update PHP and ${platform} itself, along with any add-on that bundles either, and confirm it on the live site.`
      : "The first recommendation is therefore immediate and costs nothing from us: update PHP, along with any product that bundles it, and confirm it on the live site.",
    "Beyond that, there is an option rather than an obligation. A site rebuilt on NestJS, a modern strongly typed server framework, carries fewer moving parts to keep patched: types are checked before the code runs, access rules sit in one place, and dependencies are few, current and owned by the project rather than inherited.",
    "It is the engine underneath, not the brand on top. The design, the content and the addresses people already use all carry over.",
  ].join(" ");

  return { headline, emailPoint, proposalPoint };
}
