import "server-only";

import { promises as dns } from "node:dns";
import { glashQuery } from "@/lib/glashdb/postgres";

/**
 * Is a company's website actually broken?
 *
 * This needs no model and no paid service: either the address answers or it
 * does not. Keeping it separate from research means the question can be asked
 * cheaply, often, and across the whole directory.
 *
 * The distinction that matters: a site returning 403 or 503 to an automated
 * client is alive and defending itself, which is what every large site does.
 * Calling that broken puts a false finding in front of a client. Only a domain
 * that does not resolve, or a server that never answers, is broken.
 */

/** Sites answer a browser; many refuse anything that admits to being a robot. */
const BROWSER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export type WebsiteCheck = {
  /** The server answered, whatever it said. */
  alive: boolean;
  /** HTTP status when there was one. */
  status: number | null;
  /** True when it answered but refused the automated request. */
  blocked: boolean;
  reason: string;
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

export async function checkWebsiteAlive(website: string): Promise<WebsiteCheck> {
  const url = normalise(website);
  if (!url) return { alive: false, status: null, blocked: false, reason: "The address could not be read." };

  // A domain that does not resolve is the one unambiguous failure.
  try {
    await Promise.race([
      dns.lookup(url.hostname),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
    ]);
  } catch {
    return { alive: false, status: null, blocked: false, reason: "The domain does not resolve." };
  }

  // Both schemes are tried: plenty of older sites answer on http alone.
  for (const candidate of [url.toString(), url.toString().replace(/^https:/, "http:")]) {
    try {
      const response = await fetch(candidate, {
        headers: { "User-Agent": BROWSER_AGENT, Accept: "text/html,application/xhtml+xml" },
        redirect: "follow",
        signal: AbortSignal.timeout(20_000),
      });
      const blocked = !response.ok;
      return {
        alive: true,
        status: response.status,
        blocked,
        reason: blocked
          ? `The site answered ${response.status}, which means it is running and refusing automated requests.`
          : `The site answered ${response.status}.`,
      };
    } catch {
      // Try the next scheme before concluding anything.
    }
  }

  return { alive: false, status: null, blocked: false, reason: "The server did not answer." };
}

export type WebsiteRecheckResult = {
  checked: number;
  corrected: number;
  stillBroken: number;
  remaining: number;
  companies: Array<{ id: string; company_name: string; website: string; verdict: string }>;
};

/**
 * Re-checks companies previously recorded as having a broken website and
 * corrects the ones that are simply protected.
 *
 * A corrected company becomes "unknown" rather than "modern": refusing our
 * check means we learned nothing about the site, and claiming otherwise would
 * be the same mistake in the opposite direction.
 */
export async function runWebsiteRecheckPass(input: { limit: number; actor: string }): Promise<WebsiteRecheckResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit) || 20, 1), 100);

  // Claimed by stamping the check time. Without it, a company that really is
  // broken stays in the candidate set and is re-read on the very next pass, so
  // the sweep loops over the same rows and never reaches the rest.
  const rows = await glashQuery<{ id: string; company_name: string; website: string }>(
    `update public.prospect_companies set website_check_at = now()
      where id in (
        select id from public.prospect_companies
         where website_status = 'broken' and website is not null and website_check_at is null
         order by research_priority, updated_at desc
         limit $1
         for update skip locked
      )
      returning id::text, company_name, website`,
    [limit],
  );

  const companies: WebsiteRecheckResult["companies"] = [];
  let corrected = 0;
  let stillBroken = 0;

  for (const row of rows) {
    const check = await checkWebsiteAlive(row.website).catch(() => null);

    if (check?.alive) {
      corrected += 1;
      await glashQuery(
        `update public.prospect_companies
            set website_status = 'unknown',
                issues = array_remove(issues, 'broken_website'),
                website_findings = $2::jsonb,
                updated_by = $3,
                updated_at = now()
          where id = $1::uuid`,
        [
          row.id,
          JSON.stringify([check.blocked
            ? "The website is running and refuses automated checks, which is normal for a protected site. It has not been assessed."
            : "The website loads normally."]),
          input.actor,
        ],
      ).catch(() => undefined);
    } else {
      stillBroken += 1;
      // Left as it is: the finding stands.
    }

    companies.push({
      id: row.id,
      company_name: row.company_name,
      website: row.website,
      verdict: check?.alive ? `alive (${check.status})` : check?.reason || "no answer",
    });
  }

  const remaining = await glashQuery<{ total: string }>(
    `select count(*)::text as total from public.prospect_companies
      where website_status = 'broken' and website is not null and website_check_at is null`,
  ).catch(() => [{ total: "0" }]);

  return { checked: rows.length, corrected, stillBroken, remaining: Number(remaining[0]?.total || 0), companies };
}
