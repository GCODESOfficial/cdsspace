/**
 * Real-time hunt for a way to email a company.
 *
 * Enrichment already collects addresses as a by-product of researching a
 * company, but it is deliberately shallow: it looks at the homepage and a
 * couple of search snippets, because it runs across the whole directory. This
 * runs for one company, on demand, and goes as wide as a person would - the
 * company's own contact and careers pages, press and news coverage, job posts,
 * investor and annual-report pages, and PDF material such as flyers and
 * brochures.
 *
 * Everything it returns is an address a human could have found by reading a
 * public page. Nothing is guessed from a name pattern: a made-up address that
 * bounces is worse than reporting that none was found.
 */

import { fetchPublicPage, searchOpenWeb } from "@/lib/sales-growth-research";
import { GENERIC_MAILBOX, plausibleEmail } from "@/lib/prospect-enrichment";
import { isExcludedDomain } from "@/lib/prospect-exclusions";
import { crawlSiteForEmails } from "@/lib/site-email-crawl";
import { contactUrlFor, isLinkedInProfile, platformFor, readSocialContacts, type SocialContactRead } from "@/lib/social-contact-pages";

export interface HuntedEmail {
  email: string;
  /** The page the address was actually read from. */
  source_url: string;
  /** Matches the shape enrichment already stores on the company row. */
  kind: string;
  /** Which angle turned it up, so a reviewer can judge it at a glance. */
  channel: string;
  /** Whether the address sits on the company's own domain. */
  on_domain: boolean;
}

export interface HuntReport {
  emails: HuntedEmail[];
  /** Every page actually opened, so the search is auditable. */
  visited: string[];
  /** What each social profile gave, including the ones that gave nothing. */
  socials: SocialContactRead[];
  /** Angles that were searched, whether or not they produced anything. */
  channels: string[];
  /** True when the hunt stopped because it ran out of time rather than pages. */
  exhausted: boolean;
}

const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** Pages on a company's own site that carry addresses often enough to be worth opening. */
const CONTACT_PATH = /\/(contact|contact-us|about|about-us|team|people|leadership|management|staff|impressum|legal-notice|support|help|customer-service|careers?|jobs|vacancies|recruit|work-with-us|press|media|newsroom|news|investor|investors|investor-relations|annual-report|reports|enquir|sales|partners|suppliers?)(\/|$|\?|#)/i;

/**
 * The angles searched on the open web. Each is a different kind of document
 * that tends to carry a real, monitored address.
 */
function searchAngles(companyName: string, domain: string | null, country: string | null) {
  const scope = `"${companyName}"${country ? ` ${country}` : ""}`;
  const site = domain ? domain.replace(/^www\./, "") : null;
  const angles: Array<{ channel: string; query: string }> = [
    { channel: "contact page", query: `${scope} contact email address` },
    { channel: "press and news", query: `${scope} press release "media contact" email` },
    { channel: "job posts", query: `${scope} careers job vacancy "send your CV" OR "apply" email` },
    { channel: "reports and filings", query: `${scope} annual report investor relations contact email` },
    { channel: "brochures and flyers", query: `${scope} brochure OR flyer OR catalogue filetype:pdf email` },
    { channel: "directories", query: `${scope} company profile telephone email address` },
  ];
  if (site) {
    // The queries that actually put addresses in the snippet, which is where
    // most of them are found: a search for suncoke.com returns six real
    // addresses without a single page being opened.
    angles.unshift({ channel: "own domain", query: `"@${site}" email contact` });
    angles.unshift({ channel: "contact page", query: `${site} emails for contact` });
    angles.push({ channel: "own site", query: `site:${site} contact email` });
    angles.push({ channel: "departments", query: `site:${site} ("investor relations" OR media OR press OR enquiries) email` });
    // Subdomains carry their own contacts: cmt.suncoke.com and
    // phoenix.suncoke.com each publish a different address, and neither is on
    // the main site.
    angles.push({ channel: "their other sites", query: `"@${site}" -site:${site} contact` });
  }
  return angles;
}

/** Addresses inside one document, both in `mailto:` links and in the visible text. */
function extractEmails(html: string, text: string) {
  const found = new Set<string>();
  for (const match of html.matchAll(/mailto:([^"'>?\s]+)/gi)) {
    const value = decodeURIComponent(match[1]).toLowerCase().trim();
    if (value.includes("@")) found.add(value);
  }
  for (const match of `${text}`.match(EMAIL_IN_TEXT) || []) found.add(match.toLowerCase());
  return Array.from(found);
}

/**
 * Rejects the addresses that are technically well-formed but are never a way to
 * reach the company: tracking and error-reporting mailboxes injected by the
 * platforms sites are built on, and image filenames that parse as addresses.
 */
const NOISE = /(sentry|wixpress|\.png|\.jpe?g|\.gif|\.webp|\.svg|@sentry\.|@example\.|@email\.|@domain\.|godaddy|squarespace|wordpress|namecheap|cloudflare)/i;

/**
 * Addresses that are a worked example rather than a mailbox.
 *
 * Sites that publish a company's email format illustrate it with made-up
 * names, and those examples are on the company's own domain, so every test
 * that keeps a real address keeps these too. A search for suncoke.com
 * returned jdoe@, flast@, fmlast@ and first.last@ alongside the genuine
 * ones. Writing to any of them bounces.
 */
const PLACEHOLDER_LOCAL = /^(j?doe|jane|johndoe|john\.doe|jane\.doe|f?last|fml(ast)?|flast|firstlast|first[._-]?last|last[._-]?first|firstinitial.*|name|yourname|your[._-]?email|username|user|email|someone|somebody|test|sample|example|placeholder|abc|xyz|aaa|foo|bar)$/i;

/** True when the local part is an illustration of a format, not a person. */
function looksLikePlaceholder(email: string): boolean {
  const local = email.split("@")[0] || "";
  if (PLACEHOLDER_LOCAL.test(local)) return true;
  // "first.last", "f.last", "firstname.lastname" and their kin, written out.
  return /^(first|f|fname|firstname)[._-](last|l|lname|lastname)$/i.test(local);
}

export async function huntCompanyEmails(input: {
  companyName: string;
  domain: string | null;
  website: string | null;
  country: string | null;
  /** Social profiles already known for this company, from the caller. */
  socials?: string[];
  /** Wall-clock ceiling. The route has its own limit; this keeps us inside it. */
  budgetMs?: number;
  /** How many of their pages to walk. Each one is a request to their server. */
  crawlPages?: number;
}): Promise<HuntReport> {
  const deadline = Date.now() + (input.budgetMs ?? 70_000);
  const outOfTime = () => Date.now() > deadline;

  const emails: HuntedEmail[] = [];
  const visited: string[] = [];
  const seen = new Set<string>();
  const base = input.domain ? input.domain.replace(/^www\./, "").toLowerCase() : null;

  /**
   * The company's own site, as hostnames. An address that is not on the
   * company's domain is only theirs if they themselves published it, so this
   * is what separates "their contact page" from "a page that happens to
   * mention them".
   */
  const ownHosts = new Set<string>();
  const hostOf = (url: string) => {
    try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
  };
  if (base) ownHosts.add(base);
  if (input.website) { const host = hostOf(input.website); if (host) ownHosts.add(host); }

  /** Profile pages confirmed to be this company's, trusted individually. */
  const ownProfiles = new Set<string>();

  const record = (raw: string, sourceUrl: string, channel: string) => {
    const email = raw.toLowerCase().trim().replace(/^mailto:/, "").split("?")[0];
    if (!email.includes("@") || NOISE.test(email)) return;
    if (looksLikePlaceholder(email)) return;
    if (seen.has(email)) return;
    const host = email.split("@")[1] || "";
    const onDomain = Boolean(base) && (host === base || host.endsWith(`.${base}`));

    // An address on a page the company does not own is only evidence when it
    // is on the company's own domain. Anything else is whoever else appears on
    // that page: a search for "@yesway.com email contact" reaches a WordPress
    // author listing, and the gmail address on it belongs to the author, not
    // to Yesway. Offering it under "published on their own pages" is how a
    // proposal goes to a stranger.
    const sourceHost = hostOf(sourceUrl);
    const fromOwnSite = Boolean(sourceHost) && (ownHosts.has(sourceHost)
      || Array.from(ownHosts).some((own) => sourceHost.endsWith(`.${own}`)));
    // A social profile is the company speaking too, but only that one page:
    // trusting facebook.com as a whole would put every stranger on Facebook
    // back in the results. So the profile pages are trusted one URL at a time.
    const fromOwnProfile = ownProfiles.has(sourceUrl);
    const published = fromOwnSite || fromOwnProfile;
    if (!onDomain && !published) return;

    // A free mailbox is accepted only on the company's own pages, where it is
    // often exactly how a smaller company publishes its contact details.
    if (!plausibleEmail(email, input.domain, input.companyName, { allowFreeMail: published })) return;
    seen.add(email);
    emails.push({
      email,
      source_url: sourceUrl,
      kind: GENERIC_MAILBOX.test(email) ? "general" : "personal",
      channel,
      on_domain: onDomain,
    });
  };

  /** Opens one page and reads every address off it. Failures are expected and ignored. */
  const readPage = async (url: string, channel: string) => {
    if (outOfTime() || visited.includes(url) || visited.length >= 24) return [] as string[];
    try {
      const page = await fetchPublicPage(url);
      visited.push(url);
      // A company site often redirects to another hostname of its own, and the
      // address is then recorded against the page we landed on, not the one we
      // asked for. Trust the landing host too, or their own contact page stops
      // counting as theirs.
      if (channel === "own site") { const landed = hostOf(page.url); if (landed) ownHosts.add(landed); }
      for (const email of extractEmails(page.html, page.text)) record(email, page.url, channel);
      return page.links;
    } catch {
      return [] as string[];
    }
  };

  // 1. Their own site, crawled properly.
  //
  //    This used to be the homepage plus whatever contact-looking links were
  //    on it, which reaches a small site and misses a real one. SunCoke keep
  //    their addresses three levels down at /en/about-us/contact/..., behind
  //    Cloudflare's email protection, and a search engine's index of that
  //    page is stale enough to 404. Walking the site finds all seven.
  const root = input.website || (input.domain ? `https://${input.domain}/` : null);
  let homepageLinks: string[] = [];
  if (root) {
    const ownHost = hostOf(root);
    if (ownHost) ownHosts.add(ownHost);

    const crawl = await crawlSiteForEmails({
      website: root,
      maxPages: Number(input.crawlPages ?? 30),
      budgetMs: Math.min(40_000, Math.max(deadline - Date.now() - 15_000, 10_000)),
    }).catch(() => null);
    if (crawl) {
      for (const page of crawl.visited) {
        if (!visited.includes(page)) visited.push(page);
        const host = hostOf(page);
        // Subdomains the crawl reached are theirs too: cmt.suncoke.com and
        // phoenix.suncoke.com each publish a different address.
        if (host) ownHosts.add(host);
      }
      for (const found of crawl.emails) record(found.email, found.source, "own site");
    }

    const links = await readPage(root, "own site");
    homepageLinks = links;
    const internal = links.filter((link) => {
      try {
        const parsed = new URL(link);
        return parsed.hostname.replace(/^www\./, "") === ownHost && CONTACT_PATH.test(parsed.pathname);
      } catch { return false; }
    });
    for (const link of Array.from(new Set(internal)).slice(0, 8)) {
      if (outOfTime()) break;
      await readPage(link, "own site");
    }
  }

  // 2. Their social profiles. A company that never put an address on its
  //    website has often typed one into Facebook's contact box, because that
  //    form asks for it outright. Yesway publishes only rewards@ on its site
  //    and customerservice@ on its page.
  //
  //    The profiles come from the caller and from the company's own site,
  //    never from a web search: a search for a company name reaches accounts
  //    belonging to somebody else, and an address read off the wrong profile
  //    is exactly the mistake this file exists to avoid. A link in their own
  //    footer is the company telling us which account is theirs.
  const profiles = new Set<string>();
  for (const value of input.socials || []) {
    const url = String(value || "").trim();
    // LinkedIn is kept so the search can say why it yielded nothing.
    if (url && (contactUrlFor(url) || isLinkedInProfile(url))) profiles.add(url);
  }
  for (const link of homepageLinks) {
    if (profiles.size >= 6) break;
    if (!platformFor(link)) continue;
    if (!contactUrlFor(link) && !isLinkedInProfile(link)) continue;
    profiles.add(link);
  }

  const socials: SocialContactRead[] = [];
  for (const profile of Array.from(profiles).slice(0, 6)) {
    if (outOfTime()) break;
    const read = await readSocialContacts(profile);
    if (!read) continue;
    socials.push(read);
    if (!read.declared.length && !read.mentioned.length) continue;
    // The page was confirmed to be theirs before it was opened, so what it
    // publishes counts the same as their own contact page.
    ownProfiles.add(read.url);
    visited.push(read.url);
    for (const email of read.declared) record(email, read.url, `${read.platform} contact box`);
    for (const email of read.mentioned) record(email, read.url, `${read.platform} profile`);
  }

  // 3. The open web, one angle at a time. Snippets are scanned first because
  //    they are free, then the most promising pages are actually opened.
  const angles = searchAngles(input.companyName, input.domain, input.country);
  const channels: string[] = [];
  for (const angle of angles) {
    if (outOfTime()) break;
    channels.push(angle.channel);
    const results = await searchOpenWeb(angle.query, 8);
    const worthOpening: string[] = [];
    for (const result of results) {
      if (isExcludedDomain(result.url)) continue;
      for (const email of `${result.title} ${result.description}`.match(EMAIL_IN_TEXT) || []) {
        record(email, result.url, angle.channel);
      }
      // A snippet is truncated, so the page behind it is worth reading even
      // when the snippet showed nothing.
      if (worthOpening.length < 3) worthOpening.push(result.url);
    }
    for (const url of worthOpening) {
      if (outOfTime()) break;
      await readPage(url, angle.channel);
    }
  }

  // On-domain addresses first, then named people, then anything else: that is
  // the order a person would try them in.
  emails.sort((a, b) => {
    if (a.on_domain !== b.on_domain) return a.on_domain ? -1 : 1;
    if ((a.kind === "personal") !== (b.kind === "personal")) return a.kind === "personal" ? -1 : 1;
    return a.email.localeCompare(b.email);
  });

  return { emails: emails.slice(0, 40), visited, channels, socials, exhausted: outOfTime() };
}
