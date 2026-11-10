/**
 * Reviews how company websites actually look: opens each in Chrome at desktop
 * and phone size, measures the rendered page, has the screenshots reviewed, and
 * writes the rating. See src/lib/prospect-design-review.ts for how it is judged.
 *
 * This runs on a machine with Chrome rather than on the app server, because it
 * opens untrusted pages and should not do that next to the app's credentials.
 *
 *   node scripts/review-website-designs.mjs [--limit=20] [--dry] [--all] [--concurrency=5]
 *
 * It picks up where it left off: only companies not yet reviewed are selected,
 * unless --all is given. A page that fails to open stays unreviewed and is tried
 * again on the next run.
 */
import "dotenv/config";
import { writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { createJiti } from "jiti";
import puppeteer from "puppeteer";

const arg = (name, fallback) => { const hit = process.argv.find((value) => value.startsWith(`--${name}=`)); return hit ? hit.split("=")[1] : fallback; };
const DRY = process.argv.includes("--dry");
const ALL = process.argv.includes("--all");
const LIMIT = Number(arg("limit", 0)) || 100_000;
const CONCURRENCY = Number(arg("concurrency", 5)) || 5;
const LOG = arg("log", "");

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "review-website-designs.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { renderSite } = await jiti.import("../src/lib/prospect-design-render.ts");
const { applyDesignVerdict, combineDesignScore, reviewScreenshots, scoreMeasurements, statusForScore } = await jiti.import("../src/lib/prospect-design-review.ts");

// One page's stray failure must never end a run of thousands.
process.on("unhandledRejection", (error) => { console.error("unhandled:", error?.message || error); });
process.on("uncaughtException", (error) => { console.error("uncaught:", error?.message || error); });

const say = (line) => { console.log(line); if (LOG) appendFileSync(LOG, `${line}\n`); };
const db = new pg.Pool({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 2,
});
const { rows } = await db.query(
  `select id::text, company_name, website, website_status, industry, coalesce(hq_country, country) as country
     from public.prospect_companies
    where enrichment_status = 'enriched' and website is not null
      and coalesce(website_status, 'unknown') not in ('missing', 'broken')
      ${ALL ? "" : "and design_checked_at is null"}
    order by (prospect_id is not null) desc, id
    limit $1`,
  [LIMIT],
);
await db.end();
say(`${DRY ? "Dry run: " : ""}${rows.length} companies to review, ${CONCURRENCY} at a time.`);

const launch = () => puppeteer.launch({
  headless: true,
  protocolTimeout: 60_000,
  executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
let browser = await launch();
// Chrome can die on a hostile or heavy page. Every worker shares one, so without
// this one crash would fail the whole rest of the run instantly.
let relaunching = null;
const freshBrowser = () => {
  if (browser.connected) return Promise.resolve(browser);
  relaunching ||= launch().then((next) => { browser = next; relaunching = null; return next; });
  return relaunching;
};
/** Chrome stopped answering: end it, so the next page starts a new one. */
const replaceBrowser = async () => {
  const stuck = browser;
  try { stuck.process()?.kill("SIGKILL"); } catch { /* already gone */ }
  await stuck.close().catch(() => undefined);
};
const tally = { modern: 0, dated: 0, outdated: 0, notAssessable: 0, failed: 0 };
let done = 0;
let sinceRestart = 0;

const queue = [...rows];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  for (;;) {
    const row = queue.shift();
    if (!row) return;
    // Chrome grows over a long run, so it is replaced now and then.
    if (++sinceRestart > 150) {
      sinceRestart = 0;
      const old = browser;
      browser = await launch();
      // Long enough for pages still open in it to finish.
      setTimeout(() => { old.close().catch(() => undefined); }, 90_000);
    }
    try {
      const look = async () => {
        let rendered;
        try {
          rendered = await renderSite(await freshBrowser(), row.website);
        } catch (error) {
          if (!/Connection closed|Target closed|Session closed|Protocol error|createBrowserContext|protocolTimeout/i.test(String(error?.message))) throw error;
          if (/createBrowserContext|protocolTimeout/i.test(String(error?.message))) await replaceBrowser();
          rendered = await renderSite(await freshBrowser(), row.website);
        }
        const seen = rendered.status >= 400
          ? null
          : await reviewScreenshots({ companyName: row.company_name, industry: row.industry, country: row.country, url: rendered.finalUrl, desktopJpeg: rendered.desktopJpeg, mobileJpeg: rendered.mobileJpeg });
        return { rendered, seen };
      };
      let { rendered, seen } = await look();
      // A screenshot can catch a page mid-load or a video mid-frame, so a very
      // low mark has to survive a second look before it counts.
      if (seen && "score" in seen && seen.score < 35) {
        const again = await look().catch(() => null);
        if (again?.seen && "score" in again.seen && again.seen.score > seen.score) ({ rendered, seen } = again);
      }
      const measured = scoreMeasurements(rendered.desktop, rendered.mobile);
      if (seen && "siteMismatch" in seen) {
        tally.wrongSite = (tally.wrongSite || 0) + 1;
        if (!DRY) await applyDesignVerdict({ companyId: row.id, actor: "design review", review: null, siteMismatch: seen.siteMismatch });
        say(`wrong?   ${row.company_name}  ${row.website}  ${seen.siteMismatch}`);
      } else if (!seen) {
        tally.notAssessable += 1;
        if (!DRY) await applyDesignVerdict({ companyId: row.id, actor: "design review", review: null, notAssessable: true });
        say(`n/a      ${row.company_name}  ${row.website}`);
      } else {
        const score = combineDesignScore(measured.score, seen.score);
        const review = {
          design_score: score, measured_score: measured.score, vision_score: seen.score,
          criteria: seen.criteria, measured_findings: measured.findings, summary: seen.summary, model: seen.model,
        };
        const result = DRY ? { status: statusForScore(score), score } : await applyDesignVerdict({ companyId: row.id, actor: "design review", review });
        tally[result?.status] = (tally[result?.status] || 0) + 1;
        say(`${String(result?.status).padEnd(8)} ${String(result?.score).padStart(3)}  ${row.company_name}  ${row.website}`);
      }
    } catch (error) {
      tally.failed += 1;
      say(`failed   ${row.company_name}  ${row.website}  ${String(error?.message || error).slice(0, 100)}`);
      // It stays unreviewed and is tried again next run, but it cannot keep a
      // "modern" rating that nothing has confirmed.
      if (!DRY) await applyDesignVerdict({ companyId: row.id, actor: "design review", review: null }).catch(() => undefined);
    }
    done += 1;
    if (done % 50 === 0) say(`-- ${done} of ${rows.length}: ${JSON.stringify(tally)}`);
  }
}));
await browser.close().catch(() => undefined);
say(`finished: ${done} reviewed ${JSON.stringify(tally)}`);
process.exit(0);
