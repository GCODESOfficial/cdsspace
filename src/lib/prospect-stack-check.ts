import "server-only";

import { promises as dns } from "node:dns";
import { glashQuery } from "@/lib/glashdb/postgres";

/**
 * What is a prospect's website built with?
 *
 * CDS Space sells a rebuild, so the stack is a qualifier: a PHP site, and
 * above all a PHP site running an ageing CMS, is work we can quote for and
 * move onto a typed server framework. A site already on a modern JavaScript
 * stack is not that conversation.
 *
 * This asks no model and no paid service. A server announces its stack in
 * ways that cannot be faked by accident: the header it sets, the session
 * cookie it names, the paths its own markup points at. One homepage fetch
 * answers the question, so the sweep can run over the whole directory.
 */

const BROWSER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Recorded on the company row, so the filter is an index lookup. */
export type WebsiteStack = "php" | "javascript" | "hosted_builder" | "other" | "unknown";

export type StackDetection = {
  stack: WebsiteStack;
  /** Which PHP platform, when the markup names one. */
  platform: string | null;
  /** How sure we are: "confirmed" means the server said so itself. */
  confidence: "confirmed" | "likely" | "none";
  /** Plain sentences, shown to whoever reads the company. */
  evidence: string[];
  status: number | null;
};

function normalise(website: string) {
  const raw = String(website || "").trim();
  if (!raw) return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/**
 * PHP platforms, most specific first. Each marker is something only that
 * platform emits, so a hit names the platform rather than merely the language.
 */
const PHP_PLATFORMS: Array<{ platform: string; test: RegExp; evidence: string }> = [
  { platform: "WordPress", test: /\/wp-content\/|\/wp-includes\/|wp-json|content="WordPress/i, evidence: "The markup loads WordPress paths, and WordPress runs on PHP." },
  { platform: "Joomla", test: /\/media\/jui\/|option=com_|content="Joomla/i, evidence: "The markup carries Joomla paths, and Joomla runs on PHP." },
  { platform: "Drupal", test: /drupal\.settings|data-drupal-|\/core\/(?:misc|modules|themes)\/|\/sites\/(?:default|all)\/(?:files|themes|modules)\/|content="Drupal/i, evidence: "The markup carries Drupal paths, and Drupal runs on PHP." },
  { platform: "Magento", test: /\/static\/version\d|Mage\.Cookies|mage\/cookies/i, evidence: "The page is served by Magento, which runs on PHP." },
  { platform: "PrestaShop", test: /prestashop/i, evidence: "The page is served by PrestaShop, which runs on PHP." },
  { platform: "OpenCart", test: /index\.php\?route=/i, evidence: "The links use OpenCart routing, which runs on PHP." },
  { platform: "Laravel", test: /laravel_session|\/vendor\/laravel/i, evidence: "The site carries Laravel paths, and Laravel runs on PHP." },
];

/**
 * Stacks that rule PHP out. Worth recording: it stops the sweep re-reading a
 * site we already know is not a rebuild candidate, and it tells a salesperson
 * why the company is not on the list.
 */
const NON_PHP_PLATFORMS: Array<{ platform: string; stack: WebsiteStack; test: RegExp }> = [
  { platform: "Shopify", stack: "hosted_builder", test: /cdn\.shopify\.com|Shopify\.theme/i },
  { platform: "Wix", stack: "hosted_builder", test: /static\.wixstatic\.com|wix-code/i },
  { platform: "Squarespace", stack: "hosted_builder", test: /squarespace\.com\/universal|static1\.squarespace/i },
  { platform: "Webflow", stack: "hosted_builder", test: /assets-global\.website-files\.com|data-wf-page/i },
  { platform: "Next.js", stack: "javascript", test: /\/_next\/static\/|__NEXT_DATA__/i },
  { platform: "Nuxt", stack: "javascript", test: /\/_nuxt\/|__NUXT__/i },
  { platform: "Angular", stack: "javascript", test: /ng-version="/i },
  { platform: "Sitecore", stack: "other", test: /\/-\/media\/|\/sitecore\/|sc_site=|scItemId/i },
  { platform: "Adobe Experience Manager", stack: "other", test: /\/etc\.clientlibs\/|\/content\/dam\//i },
];

/**
 * Reads the stack off one homepage.
 *
 * Header and cookie evidence outranks markup: those come from the server
 * itself. Markup evidence comes second, and a bare `.php` link last, because
 * a single stray link is the weakest honest signal there is.
 */
export async function detectWebsiteStack(website: string): Promise<StackDetection> {
  const none: StackDetection = { stack: "unknown", platform: null, confidence: "none", evidence: [], status: null };
  const url = normalise(website);
  if (!url) return { ...none, evidence: ["The address could not be read."] };

  try {
    await Promise.race([
      dns.lookup(url.hostname),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
    ]);
  } catch {
    return { ...none, evidence: ["The domain does not resolve, so the stack cannot be read."] };
  }

  for (const candidate of [url.toString(), url.toString().replace(/^https:/, "http:")]) {
    let response: Response;
    try {
      response = await fetch(candidate, {
        headers: { "User-Agent": BROWSER_AGENT, Accept: "text/html,application/xhtml+xml" },
        redirect: "follow",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      continue;
    }

    const status = response.status;
    const evidence: string[] = [];
    const powered = response.headers.get("x-powered-by") || "";
    const server = response.headers.get("server") || "";
    const cookies = response.headers.get("set-cookie") || "";

    // The server naming its own runtime. Nothing beats this.
    if (/php/i.test(powered)) {
      const version = powered.match(/php\/?\s*([\d.]+)/i)?.[1] || null;
      evidence.push(version
        ? `The server reports PHP ${version} in its X-Powered-By header.`
        : "The server reports PHP in its X-Powered-By header.");
    }
    if (/PHPSESSID/i.test(cookies)) evidence.push("The server sets a PHPSESSID session cookie, which only PHP issues.");
    const generator = `${response.headers.get("x-generator") || ""} ${response.headers.get("x-redirect-by") || ""}`;
    if (/wordpress|drupal|joomla/i.test(generator)) {
      evidence.push(`The server names ${generator.trim().split(/\s+/)[0]} in its own headers, and that platform runs on PHP.`);
    }
    if (/laravel_session/i.test(cookies)) evidence.push("The server sets a Laravel session cookie, and Laravel runs on PHP.");

    const serverSaidPhp = evidence.length > 0;

    let html = "";
    try {
      html = (await response.text()).slice(0, 400_000);
    } catch {
      html = "";
    }

    // A protected site answers an automated client with a challenge or an
    // error page. That page is not the site, so its markup proves nothing
    // either way and the company stays unread rather than being filed wrongly.
    if (!serverSaidPhp && !response.ok) {
      return { ...none, status, evidence: [`The site answered ${status} and refused the check, so the stack could not be read.`] };
    }

    let platform: string | null = null;
    for (const entry of PHP_PLATFORMS) {
      if (entry.test.test(html)) {
        platform = entry.platform;
        evidence.push(entry.evidence);
        break;
      }
    }

    // Its own pages ending in .php. Counted only where the path is the
    // document, so a query string mentioning php does not qualify, and only
    // on the company's own site: a Facebook share button points at
    // facebook.com/sharer/sharer.php on every kind of site, and was filing
    // kuka.com (Sitecore, not PHP) as PHP-built.
    const siteHost = (() => { try { return new URL(response.url || candidate).hostname.replace(/^www\./, "").toLowerCase(); } catch { return url.hostname.replace(/^www\./, "").toLowerCase(); } })();
    const phpPaths = (html.match(/(?:href|src|action)="[^"]*?\.php(?:[?"#])/gi) || []).filter((attribute) => {
      const value = attribute.replace(/^[a-z]+="/i, "").replace(/["?#]$/, "");
      try {
        const host = new URL(value, response.url || candidate).hostname.replace(/^www\./, "").toLowerCase();
        return host === siteHost || host.endsWith(`.${siteHost}`);
      } catch {
        return false;
      }
    });
    if (phpPaths.length > 0) {
      evidence.push(phpPaths.length === 1
        ? "One of the page's own links points at a .php file."
        : `${phpPaths.length} of the page's links and forms point at .php files.`);
    }

    if (evidence.length > 0) {
      // Header, cookie, or a named platform is proof. A lone .php link on its
      // own is only likely, and is reported as such rather than banked.
      const confirmed = serverSaidPhp || platform !== null || phpPaths.length >= 3;
      if (/php/i.test(server)) evidence.push(`The server header reads "${server}".`);
      return { stack: "php", platform, confidence: confirmed ? "confirmed" : "likely", evidence, status };
    }

    for (const entry of NON_PHP_PLATFORMS) {
      if (entry.test.test(html)) {
        return {
          stack: entry.stack,
          platform: entry.platform,
          confidence: "confirmed",
          evidence: [`The site is built on ${entry.platform}, so it is not a PHP rebuild candidate.`],
          status,
        };
      }
    }

    return {
      stack: html ? "other" : "unknown",
      platform: null,
      confidence: "none",
      evidence: [html
        ? "The page carries no PHP fingerprint and names no platform we recognise."
        : `The site answered ${status} but returned no page to read.`],
      status,
    };
  }

  return { ...none, evidence: ["The server did not answer, so the stack could not be read."] };
}

export type StackSweepResult = {
  checked: number;
  php: number;
  remaining: number;
  companies: Array<{
    id: string;
    company_name: string;
    website: string;
    stack: WebsiteStack;
    platform: string | null;
    confidence: string;
  }>;
};

/**
 * Reads the stack for companies that have not been read yet.
 *
 * Claimed by stamping the check time before the fetch, the same way the
 * reachability sweep claims rows: without it a company that turns out not to
 * be PHP stays in the candidate set and the sweep loops over the same rows.
 */
export async function runStackDetectionPass(input: { limit: number; actor: string }): Promise<StackSweepResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit) || 25, 1), 200);

  const rows = await glashQuery<{ id: string; company_name: string; website: string }>(
    `update public.prospect_companies set website_stack_at = now()
      where id in (
        select id from public.prospect_companies
         where website is not null
           and coalesce(website_status, 'unknown') <> 'missing'
           and website_stack_at is null
         order by research_priority, updated_at desc
         limit $1
         for update skip locked
      )
      returning id::text, company_name, website`,
    [limit],
  );

  const companies: StackSweepResult["companies"] = [];
  let php = 0;

  for (const row of rows) {
    const detection = await detectWebsiteStack(row.website).catch(() => null);
    if (!detection) continue;

    const isPhp = detection.stack === "php";
    if (isPhp) php += 1;

    await glashQuery(
      `update public.prospect_companies
          set website_stack = $2,
              website_stack_platform = $3,
              website_stack_confidence = $4,
              website_stack_evidence = $5::jsonb,
              issues = case when $6::boolean
                then (select array_agg(distinct issue) from unnest(issues || array['php_website']) as issue)
                else array_remove(issues, 'php_website') end,
              updated_by = $7,
              updated_at = now()
        where id = $1::uuid`,
      [
        row.id,
        detection.stack,
        detection.platform,
        detection.confidence,
        JSON.stringify(detection.evidence),
        isPhp,
        input.actor,
      ],
    ).catch(() => undefined);

    companies.push({
      id: row.id,
      company_name: row.company_name,
      website: row.website,
      stack: detection.stack,
      platform: detection.platform,
      confidence: detection.confidence,
    });
  }

  const remaining = await glashQuery<{ total: string }>(
    `select count(*)::text as total from public.prospect_companies
      where website is not null
        and coalesce(website_status, 'unknown') <> 'missing'
        and website_stack_at is null`,
  ).catch(() => [{ total: "0" }]);

  return { checked: rows.length, php, remaining: Number(remaining[0]?.total || 0), companies };
}
