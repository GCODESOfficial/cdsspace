/**
 * Reads what every researched prospect's website is built with.
 *
 * The admin page runs the same pass in short batches from a button. This is
 * the same work from the command line, for sweeping the whole directory in
 * one sitting: it imports the product's own detector so the script and the
 * app can never drift apart, and it claims rows by stamping website_stack_at
 * before fetching, so two runners never read the same company twice.
 *
 *   node scripts/read-website-stacks.mjs [limit]
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { createJiti } from "jiti";

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");

const jiti = createJiti(path.join(ROOT, "scripts", "read-website-stacks.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { detectWebsiteStack } = await jiti.import("../src/lib/prospect-stack-check.ts");

const LIMIT = Number(process.argv[2] || 0) || Infinity;
const BATCH = 60;
const CONCURRENCY = 12;

// A pool, not one client: the fetches run concurrently and so do their
// writes, and a single client cannot carry two queries at once.
const client = new pg.Pool({
  connectionString:
    process.env.GLASHDB_DIRECT_URL
    || process.env.DIRECT_URL
    || process.env.GLASHDB_DATABASE_URL
    || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
let checked = 0;
let php = 0;

while (checked < LIMIT) {
  const { rows } = await client.query(
    `update public.prospect_companies set website_stack_at = now()
      where id in (
        select id from public.prospect_companies
         where website is not null
           and coalesce(website_status, 'unknown') <> 'missing'
           and website_stack_at is null
         order by research_priority, updated_at desc
         limit $1 for update skip locked
      ) returning id::text, company_name, website`,
    [Math.min(BATCH, LIMIT - checked)],
  );
  if (!rows.length) break;

  const queue = [...rows];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (;;) {
      const row = queue.shift();
      if (!row) return;
      const detection = await detectWebsiteStack(row.website).catch(() => null);
      if (!detection) continue;
      const isPhp = detection.stack === "php";
      if (isPhp) php += 1;
      checked += 1;
      await client.query(
        `update public.prospect_companies
            set website_stack = $2,
                website_stack_platform = $3,
                website_stack_confidence = $4,
                website_stack_evidence = $5::jsonb,
                issues = case when $6::boolean
                  then (select array_agg(distinct issue) from unnest(issues || array['php_website']) as issue)
                  else array_remove(issues, 'php_website') end,
                updated_by = 'website stack sweep',
                updated_at = now()
          where id = $1::uuid`,
        [row.id, detection.stack, detection.platform, detection.confidence, JSON.stringify(detection.evidence), isPhp],
      ).catch(() => undefined);
      if (isPhp) console.log(`PHP  ${(detection.platform || "unnamed").padEnd(12)} ${row.company_name}  ${row.website}`);
    }
  }));
  console.log(`-- ${checked} read, ${php} built with PHP`);
}

console.log(`done: ${checked} read, ${php} built with PHP`);
await client.end();
