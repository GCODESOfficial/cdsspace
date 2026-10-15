/**
 * Adds companies to the prospect directory by working back from email addresses.
 *
 * The same code path the admin panel uses, run from a terminal so a long list
 * can take its time reading each company's website without a request timing
 * out. Pass one or more files of addresses:
 *
 *   npm run import-prospect-emails -- --file list.txt --country "United Arab Emirates"
 *   npm run import-prospect-emails -- --file a.txt --file b.txt --dry-run
 */

import { readFileSync } from "node:fs";
import { reverseEngineerFromEmails } from "@/lib/prospect-email-reverse";
import { mergeCandidates } from "@/lib/prospect-import";
import { dedupeCandidates } from "@/lib/prospect-generation";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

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

async function main() {
  const files = args("file");
  if (!files.length) throw new Error("Pass at least one --file of email addresses.");
  const country = arg("country") || null;
  const label = arg("label") || `Emails, ${new Date().toISOString().slice(0, 10)}`;
  const actor = arg("actor") || "script@cdsspace.pro";
  const dryRun = process.argv.includes("--dry-run");

  const raw = files.map((file) => readFileSync(file, "utf8")).join("\n");
  console.log(`Reading ${files.length} file(s)${country ? ` for ${country}` : ""}.`);

  const reversed = await reverseEngineerFromEmails({ raw, country, lookupWebsites: true });

  const resolved = reversed.outcomes.filter((entry) => entry.status === "resolved");
  const merged = reversed.outcomes.filter((entry) => entry.status === "merged");
  const free = reversed.outcomes.filter((entry) => entry.status === "free_mailbox");
  const unusable = reversed.outcomes.filter((entry) => entry.status === "unusable");

  console.log("");
  console.log(`  ${resolved.length} companies worked back from their addresses`);
  console.log(`  ${reversed.resolvedFromWebsite} named from the company's own website, ${resolved.length - reversed.resolvedFromWebsite} from the domain alone`);
  console.log(`  ${merged.length} extra addresses merged into a company already found`);
  console.log(`  ${free.length} personal mailboxes skipped`);
  console.log(`  ${unusable.length} entries unusable`);
  console.log("");

  for (const entry of resolved) {
    if (entry.status !== "resolved") continue;
    console.log(`  ${entry.source === "website" ? "site " : "stub "} ${entry.domain.padEnd(32)} ${entry.company}`);
  }
  for (const entry of free) {
    if (entry.status !== "free_mailbox") continue;
    console.log(`  skip  ${entry.email} (${entry.domain} is a mailbox provider)`);
  }
  for (const entry of unusable) {
    if (entry.status !== "unusable") continue;
    console.log(`  bad   ${entry.email} (${entry.reason})`);
  }

  if (dryRun) {
    console.log("\nDry run, nothing was written.");
    return;
  }

  const entries = dedupeCandidates(reversed.candidates);
  const batch = await glashMaybeOne<{ id: string }>(
    `insert into public.prospect_import_batches (label,source_kind,source_url,raw_input,status,discovered_count,created_by)
     values ($1,'email',null,$2,'parsed',$3,$4) returning id`,
    [label, raw.slice(0, 100_000), entries.length, actor],
  );
  if (!batch) throw new Error("The import batch could not be recorded.");

  const result = await mergeCandidates(entries, batch.id, actor);
  await glashQuery(
    `update public.prospect_import_batches set created_count=$2, duplicate_count=$3, updated_at=now() where id=$1`,
    [batch.id, result.created, result.merged],
  );

  console.log("");
  console.log(`Added ${result.created} new companies, merged ${result.merged} into companies already in the directory.`);
  console.log(`Batch ${batch.id} recorded as "${label}".`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
