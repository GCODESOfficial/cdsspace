/**
 * Researches every queued company in one or more import batches.
 *
 * The background runner walks the whole directory oldest-first, so a batch
 * added today would sit behind a million older rows. This drains named batches
 * instead, which is what you want right after an import.
 *
 *   npm run research-prospect-batch -- --batch <uuid> --batch <uuid>
 *   npm run research-prospect-batch -- --source email --minutes 45
 */

import { runEnrichmentPass } from "@/lib/prospect-research-pass";
import { glashQuery } from "@/lib/glashdb/postgres";

function args(name: string) {
  const found: string[] = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] === `--${name}`) found.push(process.argv[index + 1]);
  }
  return found;
}

function arg(name: string) {
  return args(name)[0];
}

const BATCH_SIZE = 4;

async function queuedIn(batchIds: string[]) {
  const [row] = await glashQuery<{ n: number }>(
    `select count(*)::int as n from public.prospect_companies
      where batch_id = any($1::uuid[]) and enrichment_status = 'queued'`,
    [batchIds],
  );
  return Number(row?.n || 0);
}

async function main() {
  let batchIds = args("batch");
  const source = arg("source");
  if (!batchIds.length && source) {
    const rows = await glashQuery<{ id: string }>(
      `select id from public.prospect_import_batches where source_kind = $1 order by created_at`,
      [source],
    );
    batchIds = rows.map((row) => row.id);
  }
  if (!batchIds.length) throw new Error("Pass --batch <uuid> or --source <kind>.");

  const actor = arg("actor") || "script@cdsspace.pro";
  const minutes = Number(arg("minutes") || 90);
  const deadline = Date.now() + Math.max(1, minutes) * 60_000;

  const startQueued = await queuedIn(batchIds);
  console.log(`${batchIds.length} batch(es), ${startQueued} companies queued. Budget ${minutes} minutes.\n`);
  if (!startQueued) return console.log("Nothing is queued in these batches.");

  let done = 0;
  let passes = 0;
  while (Date.now() < deadline) {
    const remainingHere = await queuedIn(batchIds);
    if (!remainingHere) break;

    const started = Date.now();
    let processedThisPass = 0;
    for (const batchId of batchIds) {
      if (Date.now() >= deadline) break;
      const result = await runEnrichmentPass({ limit: BATCH_SIZE, actor, batchId });
      processedThisPass += result.processed.length;
      for (const company of result.processed) {
        console.log(`  ${String(company.deal_score ?? "").toString().padStart(3)}  ${company.company_name}`);
      }
    }
    done += processedThisPass;
    passes += 1;
    if (!processedThisPass) break;
    console.log(`  pass ${passes}: ${processedThisPass} researched in ${((Date.now() - started) / 1000).toFixed(0)}s, ${remainingHere - processedThisPass} left\n`);
  }

  const left = await queuedIn(batchIds);
  console.log(`\nResearched ${done} companies. ${left} still queued in these batches.`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
