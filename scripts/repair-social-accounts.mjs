/**
 * Corrects social accounts that were never accounts.
 *
 * A website embeds its own videos and posts, and those links were being
 * recorded as the company's account. Reading an embedded video player and
 * finding no profile picture then produced the finding "no profile image could
 * be read", which is a claim a prospect can disprove by opening their own
 * channel. This repairs both halves: it turns a content link back into the
 * account that published it, and it removes every unproven "missing" finding
 * along with the issues those findings raised.
 *
 *   node scripts/repair-social-accounts.mjs [--apply] [limit]
 *
 * Without --apply it only reports what it would change.
 */
import "dotenv/config";
import path from "node:path";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { createJiti } from "jiti";

const ROOT = process.cwd();
const SHIM = path.join(ROOT, "node_modules", ".server-only-shim.cjs");
writeFileSync(SHIM, "module.exports = {};\n");
const jiti = createJiti(path.join(ROOT, "scripts", "repair-social-accounts.mjs"), {
  alias: { "@": path.join(ROOT, "src"), "server-only": SHIM },
  interopDefault: true,
});
const { resolveSocialAccount, readYouTubeChannel } = await jiti.import("../src/lib/prospect-social-accounts.ts");

const APPLY = process.argv.includes("--apply");
const LIMIT = Number(process.argv.find((value) => /^\d+$/.test(value))) || 100000;

const client = new pg.Pool({
  connectionString: process.env.GLASHDB_DIRECT_URL || process.env.DIRECT_URL || process.env.GLASHDB_DATABASE_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

/** A social profile finding we never actually proved. */
function unproven(finding) {
  if (finding?.status !== "missing") return false;
  const area = String(finding.area || "").toLowerCase();
  if (!/profile|logo/.test(area)) return false;
  // Website findings are about the company's own site, which we can read, so
  // those stand. Only the platform claims are being withdrawn.
  return !area.startsWith("website") && !area.startsWith("social presence");
}

const { rows } = await client.query(
  `select id::text, company_name, socials, brand_consistency, issues
     from public.prospect_companies
    where socials is not null
      and (socials::text ~ 'youtube\\.com/(embed|watch|shorts)|youtu\\.be/|instagram\\.com/p/|facebook\\.com/(sharer|plugins)|twitter\\.com/intent'
           or brand_consistency::text like '%No profile image could be read%')
    order by updated_at desc
    limit $1`,
  [LIMIT],
);

console.log(`${rows.length} companies to look at.${APPLY ? "" : " Reporting only; pass --apply to write."}`);

let linksFixed = 0;
let linksDropped = 0;
let findingsWithdrawn = 0;
let youtubeConfirmed = 0;
let issuesCleared = 0;

for (const row of rows) {
  const socials = Array.isArray(row.socials) ? row.socials : [];
  const findings = Array.isArray(row.brand_consistency) ? row.brand_consistency : [];
  const issues = Array.isArray(row.issues) ? row.issues : [];

  const nextSocials = [];
  for (const social of socials) {
    const account = await resolveSocialAccount(social).catch(() => null);
    if (!account) { linksDropped += 1; continue; }
    if (account !== social.url) linksFixed += 1;
    if (!nextSocials.some((entry) => entry.platform === social.platform)) {
      nextSocials.push({ platform: social.platform, url: account });
    }
  }

  // Everything unproven is withdrawn. YouTube is then re-read properly, so a
  // channel that really has no picture keeps an honest finding.
  let nextFindings = findings.filter((finding) => {
    if (!unproven(finding)) return true;
    findingsWithdrawn += 1;
    return false;
  });

  const youtube = nextSocials.find((social) => social.platform === "youtube");
  if (youtube) {
    nextFindings = nextFindings.filter((finding) => !String(finding.area || "").toLowerCase().startsWith("youtube profile"));
    const channel = await readYouTubeChannel(youtube.url).catch(() => null);
    if (channel?.profileImageUrl) {
      youtubeConfirmed += 1;
      nextFindings.push({
        area: "youtube profile",
        status: "unchecked",
        detail: `The YouTube channel${channel.title ? ` (${channel.title})` : ""} has a profile picture${channel.bannerUrl ? " and channel art" : ""}, read from the channel itself. Compare it with the website logo by eye.`,
        evidence: [youtube.url, channel.profileImageUrl, ...(channel.bannerUrl ? [channel.bannerUrl] : [])],
      });
    } else if (channel) {
      nextFindings.push({
        area: "youtube profile",
        status: "missing",
        detail: `The YouTube channel${channel.title ? ` (${channel.title})` : ""} was read in full and carries no profile picture.`,
        evidence: [youtube.url],
      });
    }
  }

  // The issues those findings raised are recomputed from what is left, by the
  // same rules research uses, rather than being cleared blindly.
  const stillMissingProfile = nextFindings.some((finding) => finding.status === "missing" && /profile/i.test(String(finding.area || "")));
  const stillMissingBrandAsset = nextFindings.some((finding) => (
    finding.status === "missing" && /brand image|logo|profile|social presence/i.test(String(finding.area || ""))
  ));

  const nextIssues = issues.filter((issue) => {
    if (issue === "poor_social_design") return stillMissingProfile && nextSocials.length > 0;
    if (issue === "poor_branding") return stillMissingBrandAsset || nextSocials.length === 0;
    return true;
  });
  if (nextIssues.length !== issues.length) issuesCleared += issues.length - nextIssues.length;

  const changed = JSON.stringify(nextSocials) !== JSON.stringify(socials)
    || JSON.stringify(nextFindings) !== JSON.stringify(findings)
    || nextIssues.length !== issues.length;

  if (changed && APPLY) {
    await client.query(
      `update public.prospect_companies
          set socials = $2::jsonb, brand_consistency = $3::jsonb, issues = $4::text[],
              updated_by = 'social account repair', updated_at = now()
        where id = $1::uuid`,
      [row.id, JSON.stringify(nextSocials), JSON.stringify(nextFindings), nextIssues],
    );
  }
  if (changed) console.log(`${APPLY ? "fixed" : "would fix"}: ${row.company_name}`);
}

console.log(`links corrected ${linksFixed}, links dropped ${linksDropped}, findings withdrawn ${findingsWithdrawn}, YouTube channels confirmed to have artwork ${youtubeConfirmed}, issues cleared ${issuesCleared}`);
await client.end();
