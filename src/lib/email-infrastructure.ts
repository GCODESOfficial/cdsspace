/**
 * Addresses that run a domain rather than answer for a business.
 *
 * Reading a company's public records turns up the mailboxes its hosting and
 * registration are administered from, and they look exactly like contacts:
 * well-formed, on a real domain, often on the company's own. They are not.
 * namehost@worldnic.com was stored as the way to reach fifty-nine different
 * companies, Berkshire Hathaway among them, and it had already become the
 * address a proposal to Berkshire would have been sent to.
 *
 * Two kinds, and both have to be named exactly rather than matched loosely.
 * A substring test for "registrar" throws away firmapost@registrar.no, which
 * is a Norwegian company and a perfectly good contact.
 */

/**
 * Mailboxes that exist to administer a domain or receive complaints about it.
 * These are never a route to a decision maker, on whatever domain they sit:
 * hostmaster@visa.com is Visa's own address and still not a sales contact.
 */
const INFRASTRUCTURE_MAILBOX = new Set([
  "hostmaster", "postmaster", "dns-admin", "dnsadmin", "dns", "namehost",
  "noc", "abuse", "domainabuse", "whois", "registrar", "tech", "techcontact",
  "soa", "nameserver", "ns-admin",
  // Looks after the website, not the business. A crawl of suncoke.com turns
  // it up beside their investor relations and procurement addresses, and it
  // is the one nobody wants a proposal at.
  "webmaster", "sitemaster", "siteadmin", "root",
]);

/**
 * Registrars, DNS operators and privacy shields. An address here belongs to
 * the service, not to the company whose record it appears on.
 */
const REGISTRAR_DOMAIN = new Set([
  "worldnic.com", "networksolutions.com", "markmonitor.com", "cscglobal.com",
  "cscprotectsbrands.com", "domainsbyproxy.com", "whoisguard.com",
  "privacyprotect.org", "withheldforprivacy.com", "contactprivacy.com",
  "perfectprivacy.com", "identity-protect.org", "privacyguardian.org",
  "tucows.com", "enomdomains.com", "enom.com", "namecheap.com",
  "godaddy.com", "secureserver.net", "gandi.net", "ovh.net", "key-systems.net",
  "realtimeregister.com", "internet.bs", "joker.com", "epag.de",
  "registrar-servers.com", "dynadot.com", "porkbun.com", "hover.com",
  "name.com", "ionos.com", "1and1.com",
]);

/**
 * True when this address administers a domain instead of answering for a
 * business, and so must never be stored as a company contact or offered as
 * somewhere to send a proposal.
 */
export function isInfrastructureMailbox(email: string): boolean {
  const address = String(email || "").trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  const local = address.slice(0, at);
  const host = address.slice(at + 1).replace(/^www\./, "");

  if (INFRASTRUCTURE_MAILBOX.has(local)) return true;

  // Providers prefix their own name, as in azuredns-hostmaster@microsoft.com,
  // cloud-dns-hostmaster@google.com and rm-hostmaster@ems.att.com. Only a
  // suffix on a separator counts, so christian@renomme-as.no is untouched.
  if (/[.\-_](hostmaster|postmaster|dns-admin|dnsadmin|nameserver)$/.test(local)) return true;

  if (REGISTRAR_DOMAIN.has(host)) return true;
  // A subdomain of a registrar is the registrar.
  for (const domain of REGISTRAR_DOMAIN) {
    if (host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

/**
 * The first address in a list that is worth writing to, or an empty string.
 *
 * The check above was being made where addresses are found and again where
 * mail is sent, but not in between, where a proposal picks which of a
 * company's addresses to put on itself. So six proposals were addressed to
 * cloud-dns-hostmaster@google.com, azuredns-hostmaster@microsoft.com and
 * rm-hostmaster@ems.att.com: proposals about Upheaval Corp and Einride that
 * would have arrived at Google and Microsoft.
 *
 * Choosing a recipient is exactly where this belongs, so it is one call that
 * every path can make rather than a rule each path remembers separately.
 * Returning nothing is correct: a proposal with no recipient is visibly
 * unfinished, where one addressed to a registrar looks ready to send.
 */
export function firstContactableEmail(candidates: Array<string | null | undefined>): string {
  for (const candidate of candidates) {
    const address = String(candidate || "").trim().toLowerCase();
    if (!address || !address.includes("@")) continue;
    if (isInfrastructureMailbox(address)) continue;
    return address;
  }
  return "";
}
