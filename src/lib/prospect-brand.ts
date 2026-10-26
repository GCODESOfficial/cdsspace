import "server-only";

import { createHash } from "node:crypto";
import { chatComplete, type ChatContentPart } from "@/lib/ai/openai";
import { resolveSocialAccount, readYouTubeChannel } from "@/lib/prospect-social-accounts";
import { visionCallBudget } from "@/lib/prospect-ai-mode";
import sharp from "sharp";

/**
 * Brand consistency between a company's website and its social accounts, and
 * whether both the bare domain and the www host actually serve the site.
 *
 * Exact file matches are detected locally. Different crops, backgrounds,
 * colourways, lockups, resolutions and aspect ratios are normal logo variants,
 * so they are never treated as inconsistencies on dimensions alone. When an
 * OpenAI key is configured, the public images are also compared visually.
 */

const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface BrandAsset {
  source: string;
  url: string;
  hash: string;
  width: number | null;
  height: number | null;
  bytes: number;
  /** Small normalised raster used only for the server-side visual comparison. */
  visionUrl?: string;
}

export interface BrandFinding {
  area: string;
  status: "consistent" | "variant" | "differs" | "missing" | "unchecked";
  detail: string;
  evidence: string[];
}

export interface DomainVariant {
  host: string;
  url: string;
  status: number | null;
  ok: boolean;
  redirectsTo: string | null;
  note: string;
}

/**
 * Corrects findings saved by the former file-and-dimension comparison. It does
 * not rewrite genuine reviewed differences; only the old known false-positive
 * explanations are converted to a neutral variant or unchecked state.
 */
/**
 * Brand findings that look like a difference but are not one. Artwork that is
 * merely formatted differently is a variant; a page that does not show the
 * name is inconclusive. Neither counts as an inconsistency.
 *
 * The database ranks the prospect directory by the issues a row shows, so
 * public.prospect_visible_issue_count repeats these two patterns in SQL.
 * scripts/check-prospect-issue-rule.mjs fails the build if they drift apart:
 * change one, ship a migration that changes the other.
 */
export const BRAND_VARIANT_PATTERN = /different image file from the closest brand image|does not match any brand image.*different shape/i;
export const BRAND_INCONCLUSIVE_PATTERN = /does not visibly carry the company name/i;

export function normalizeBrandFindings(value: unknown): BrandFinding[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const area = typeof item.area === "string" ? item.area.trim().slice(0, 160) : "";
    const detail = typeof item.detail === "string" ? item.detail.trim().slice(0, 2000) : "";
    const evidence = Array.isArray(item.evidence)
      ? item.evidence.map((entry) => typeof entry === "string" ? entry.trim() : "").filter(Boolean).slice(0, 8)
      : [];
    const rawStatus = String(item.status || "unchecked");
    const knownStatus = ["consistent", "variant", "differs", "missing", "unchecked"].includes(rawStatus)
      ? rawStatus as BrandFinding["status"]
      : "unchecked";
    if (!area || !detail) return [];

    if (knownStatus === "differs" && BRAND_VARIANT_PATTERN.test(detail)) {
      return [{
        area,
        status: "variant" as const,
        detail: `${area.replace(/ logo$/i, "")} and the official website use differently formatted brand artwork. File bytes, crop, canvas shape, dimensions, and colour treatment do not make this an identity inconsistency. Re-run the audit for an AI-assisted visual comparison.`,
        evidence,
      }];
    }
    if (knownStatus === "differs" && BRAND_INCONCLUSIVE_PATTERN.test(detail)) {
      return [{
        area,
        status: "unchecked" as const,
        detail: "The platform did not expose enough public page copy to verify the displayed name. This is inconclusive and is not recorded as an inconsistency.",
        evidence,
      }];
    }
    return [{ area, status: knownStatus, detail, evidence }];
  });
}

function absolute(value: string, base: string) {
  try {
    return new URL(value, base).toString();
  } catch {
    return null;
  }
}

/** Logo and brand imagery a page advertises about itself, best candidate first. */
export function brandImageCandidates(html: string, pageUrl: string) {
  const found: Array<{ source: string; url: string }> = [];
  const push = (source: string, value: string | undefined) => {
    const url = value ? absolute(value.trim(), pageUrl) : null;
    if (url && !found.some((entry) => entry.url === url)) found.push({ source, url });
  };

  push("og:image", html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1]);
  push("og:image", html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)?.[1]);
  push("twitter:image", html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i)?.[1]);
  push("apple-touch-icon", html.match(/<link[^>]+rel=["'][^"']*apple-touch-icon[^"']*["'][^>]+href=["']([^"']+)["']/i)?.[1]);
  push("icon", html.match(/<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)["']/i)?.[1]);

  // An <img> the page itself calls a logo is usually the real mark.
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/logo|brand|wordmark/i.test(tag)) continue;
    push("site logo", tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]);
    if (found.length > 6) break;
  }
  return found.slice(0, 6);
}

/** Reads pixel dimensions out of an image header without decoding the image. */
function imageSize(buffer: Buffer): { width: number | null; height: number | null } {
  if (buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length > 10 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (buffer.length > 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    if (buffer.toString("ascii", 12, 16) === "VP8X") return { width: (buffer.readUIntLE(24, 3) & 0xffffff) + 1, height: (buffer.readUIntLE(27, 3) & 0xffffff) + 1 };
    return { width: null, height: null };
  }
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      const marker = buffer[offset + 1];
      const length = buffer.readUInt16BE(offset + 2);
      // Start-of-frame markers carry the dimensions.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
  }
  return { width: null, height: null };
}

async function fetchAsset(source: string, url: string): Promise<BrandAsset | null> {
  try {
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return null;
    const type = response.headers.get("content-type") || "";
    if (!/^image\//i.test(type)) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > 8_000_000) return null;
    const { width, height } = imageSize(buffer);
    let visionUrl: string | undefined;
    if (process.env.OPENAI_API_KEY) {
      try {
        const raster = await sharp(buffer, { limitInputPixels: 16_000_000 })
          .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
          .png({ compressionLevel: 8 })
          .toBuffer();
        if (raster.length <= 3_000_000) visionUrl = `data:image/png;base64,${raster.toString("base64")}`;
      } catch {
        // Some remote assets are malformed. The public URL remains available
        // to the model when it is already a supported image format.
      }
    }
    return { source, url, hash: createHash("sha256").update(buffer).digest("hex").slice(0, 32), width, height, bytes: buffer.length, visionUrl };
  } catch {
    return null;
  }
}

/** Every brand image a page serves, so a like-for-like comparison is possible. */
export async function brandAssetsFor(html: string, pageUrl: string, limit = 4) {
  const assets: BrandAsset[] = [];
  for (const candidate of brandImageCandidates(html, pageUrl)) {
    const asset = await fetchAsset(candidate.source, candidate.url);
    if (asset && !assets.some((entry) => entry.hash === asset.hash)) assets.push(asset);
    if (assets.length >= limit) break;
  }
  return assets;
}

/** The first brand image a page actually serves. */
export async function brandAssetFor(html: string, pageUrl: string) {
  return (await brandAssetsFor(html, pageUrl, 1))[0] || null;
}

function ratio(asset: BrandAsset) {
  return asset.width && asset.height ? asset.width / asset.height : null;
}

type BrandRelationship = {
  relationship: "same_brand_variant" | "different_brand" | "uncertain";
  confidence: number;
  reason: string;
};

function jsonObject(value: string) {
  const cleaned = value.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  return JSON.parse(cleaned) as Record<string, unknown>;
}

/**
 * Uses the configured OpenAI vision-capable model to compare the actual marks,
 * not their file names or canvas dimensions. The result remains conservative:
 * only a high-confidence different identity can become an inconsistency.
 */
async function reviewBrandRelationship(input: {
  companyName: string;
  platform: string;
  profile: BrandAsset;
  website: BrandAsset[];
}): Promise<BrandRelationship | null> {
  if (!process.env.OPENAI_API_KEY) return null;

  const content: ChatContentPart[] = [
    {
      type: "text",
      text: [
        `Company: ${input.companyName}`,
        `Social platform: ${input.platform}`,
        "The first image is the social profile image. The remaining images are public brand images from the official website.",
        "Decide whether the images express the same core brand identity. Ignore normal variants such as symbol-only versus wordmark, horizontal versus stacked lockups, crops, padding, canvas ratio, resolution, monochrome or reversed colourways, and light versus dark backgrounds.",
        "Return different_brand only when the core mark or named identity is clearly different. If an image is unreadable or the relationship cannot be established, return uncertain.",
        "Return only JSON: {relationship: same_brand_variant|different_brand|uncertain, confidence: number from 0 to 1, reason: one concise evidence-based sentence}.",
      ].join("\n"),
    },
    { type: "text", text: "Social profile image:" },
    { type: "image_url", image_url: { url: input.profile.visionUrl || input.profile.url, detail: "low" } },
  ];

  input.website.slice(0, 4).forEach((asset, index) => {
    content.push({ type: "text", text: `Official website brand image ${index + 1}:` });
    content.push({ type: "image_url", image_url: { url: asset.visionUrl || asset.url, detail: "low" } });
  });

  try {
    const { text } = await chatComplete([
      {
        role: "system",
        content: "You are a conservative brand identity reviewer. Different executions of the same mark are variants, not inconsistencies. Do not use file dimensions, aspect ratio, crop, or colour treatment as proof of a different brand.",
      },
      { role: "user", content },
    ], {
      model: process.env.OPENAI_VISION_MODEL || process.env.OPENAI_DEFAULT_MODEL || "gpt-4o-mini",
      temperature: 0.1,
      max_tokens: 300,
      response_format: { type: "json_object" },
    });
    const parsed = jsonObject(text);
    const relationship = String(parsed.relationship || "") as BrandRelationship["relationship"];
    if (!["same_brand_variant", "different_brand", "uncertain"].includes(relationship)) return null;
    return {
      relationship,
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),
      reason: typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 500) : "",
    };
  } catch {
    return null;
  }
}

/**
 * Compares each social account's brand image against the website's. File and
 * shape differences are treated as normal variants. A finding is marked as a
 * genuine difference only after strong visual evidence of another identity.
 */
export async function assessBrandConsistency(input: {
  companyName: string;
  siteHtml: string;
  siteUrl: string;
  socials: Array<{ platform: string; url: string }>;
  /** True when an open web search for the company's accounts was actually run. */
  searchedForAccounts?: boolean;
}): Promise<BrandFinding[]> {
  const findings: BrandFinding[] = [];
  const siteAssets = input.siteHtml ? await brandAssetsFor(input.siteHtml, input.siteUrl) : [];
  const siteAsset = siteAssets[0] || null;

  if (!siteAsset) {
    // A site we could not read proves nothing. And even on a page we did
    // read, "no logo" would be wrong: a logo is often an inline SVG or a CSS
    // background, neither of which is an image file to find. What can be
    // stated is the narrow, checkable fact: nothing is published for a link
    // preview to show.
    findings.push(input.siteHtml
      ? {
        area: "Website brand image",
        status: "missing",
        detail: "The homepage publishes no social preview image, so a link to this site shares with no brand mark on it.",
        evidence: input.siteUrl ? [input.siteUrl] : [],
      }
      : {
        area: "Website brand image",
        status: "unchecked",
        detail: "The website could not be read automatically, so its brand imagery was not assessed.",
        evidence: input.siteUrl ? [input.siteUrl] : [],
      });
  }

  // Comparing logos is the only part of research that pays for vision, and a
  // company with six accounts used to mean six calls. The free checks below
  // (identical bytes, matching shape) run on every account regardless; only
  // the genuinely ambiguous ones spend the budget, closest shape first.
  let visionBudget = visionCallBudget();

  for (const social of input.socials.slice(0, 6)) {
    // A link to a video or a post belongs to an account but is not one, and
    // reading it tells us nothing about the account's artwork. YouTube will
    // name the channel behind one of its videos, so that case is rescued;
    // anything else is left unchecked rather than judged.
    const accountUrl = await resolveSocialAccount(social).catch(() => null);
    if (!accountUrl) {
      findings.push({
        area: `${social.platform} profile`,
        status: "unchecked",
        detail: `The ${social.platform} link on the website points at a post or an embedded item rather than the account itself, so the account's artwork was not assessed.`,
        evidence: [social.url],
      });
      continue;
    }

    // YouTube is read properly rather than scraped like a web page: the
    // official API when a key is configured, the channel page otherwise. Both
    // give the real avatar and channel art. A channel we could not read is
    // recorded as unread, never as a channel without a picture.
    let preloaded: Awaited<ReturnType<typeof fetchAsset>> = null;
    let channelTitle: string | null = null;
    if (social.platform === "youtube") {
      const channel = await readYouTubeChannel(accountUrl).catch(() => null);
      if (!channel) {
        findings.push({
          area: "youtube profile",
          status: "unchecked",
          detail: "The YouTube channel could not be read automatically, so its artwork was not assessed.",
          evidence: [accountUrl],
        });
        continue;
      }
      channelTitle = channel.title;
      if (!channel.profileImageUrl) {
        findings.push({
          area: "youtube profile",
          status: "missing",
          detail: `The YouTube channel${channel.title ? ` (${channel.title})` : ""} was read in full and carries no profile picture.`,
          evidence: [accountUrl],
        });
        continue;
      }
      preloaded = await fetchAsset("youtube avatar", channel.profileImageUrl).catch(() => null);
      if (!preloaded) {
        findings.push({
          area: "youtube profile",
          status: "unchecked",
          detail: `The YouTube channel${channel.title ? ` (${channel.title})` : ""} has a profile picture, but it could not be downloaded for comparison with the website logo.`,
          evidence: [accountUrl, channel.profileImageUrl],
        });
        continue;
      }
    }

    let html = "";
    if (!preloaded) {
      try {
        const response = await fetch(accountUrl, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(12_000) });
        html = response.ok ? (await response.text()).slice(0, 400_000) : "";
      } catch {
        html = "";
      }
    }
    if (!preloaded && !html) {
      findings.push({
        area: `${social.platform} profile`,
        status: "unchecked",
        detail: `The ${social.platform} profile could not be read automatically, which is normal for that platform. Compare its picture with the website logo by eye.`,
        evidence: [accountUrl],
      });
      continue;
    }

    const profileAsset = preloaded || await brandAssetFor(html, accountUrl);
    const handleMatches = preloaded
      ? new RegExp(input.companyName.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(channelTitle || "")
      : new RegExp(input.companyName.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(html.slice(0, 40_000));

    if (!profileAsset) {
      // Reaching here means the page answered but served no image we could
      // read, which on these platforms almost always means a login wall or a
      // page built by script rather than an account with no picture. Saying
      // "missing" would put a claim in front of a prospect that they can
      // disprove by opening their own profile, so it stays unchecked.
      findings.push({
        area: `${social.platform} profile`,
        status: "unchecked",
        detail: `The ${social.platform} account answered but served no readable profile image, which is usual for that platform's automated access. Compare its picture with the website logo by eye.`,
        evidence: [accountUrl],
      });
      continue;
    }
    if (!siteAsset) continue;

    // Compare against every brand image the site serves, not just the first.
    // A site's og:image is a wide preview card while a profile picture is square,
    // so comparing those two shapes proves nothing. The closest-shaped site asset
    // is the fair comparison, and an exact byte match anywhere means consistent.
    const sameFile = siteAssets.some((asset) => asset.hash === profileAsset.hash);
    const profileRatio = ratio(profileAsset);
    const comparable = profileRatio === null
      ? siteAsset
      : siteAssets.reduce((best, asset) => {
        const current = ratio(asset);
        const bestRatio = ratio(best);
        if (current === null) return best;
        if (bestRatio === null) return asset;
        return Math.abs(current - profileRatio) < Math.abs(bestRatio - profileRatio) ? asset : best;
      }, siteAsset);
    // An identical file, or a shape that matches a site asset closely, is
    // already an answer. Vision is reserved for what those cannot settle.
    const comparableRatio = ratio(comparable);
    const shapeMatches = profileRatio !== null && comparableRatio !== null
      && Math.abs(comparableRatio - profileRatio) <= 0.08;
    const settledForFree = sameFile || (shapeMatches && handleMatches);
    const visualReview = settledForFree || visionBudget <= 0 ? null : await reviewBrandRelationship({
      companyName: input.companyName,
      platform: social.platform,
      profile: profileAsset,
      website: siteAssets,
    });
    if (visualReview) visionBudget -= 1;
    const confirmedDifferent = handleMatches && visualReview?.relationship === "different_brand" && visualReview.confidence >= 0.9;
    const confirmedVariant = visualReview?.relationship === "same_brand_variant" && visualReview.confidence >= 0.55;

    findings.push({
      area: `${social.platform} logo`,
      status: sameFile ? "consistent" : confirmedDifferent ? "differs" : "variant",
      detail: sameFile
        ? `The ${social.platform} profile uses the same brand image file the website publishes, so the mark is consistent across both.`
        : confirmedDifferent
          ? `The ${social.platform} profile appears to use a genuinely different brand identity from the official website. ${visualReview?.reason || "The core mark differs, beyond a normal crop, lockup, colourway, or size variant."}`
          : confirmedVariant
            ? `The ${social.platform} profile and official website use the same core brand identity in different valid executions. ${visualReview?.reason || "The change is a crop, lockup, colourway, or format variant rather than a different logo."}`
            : `The ${social.platform} profile image is a different file or format from the website artwork, but that alone is not a brand inconsistency. Treat it as a valid brand variant unless a visual review confirms a different core mark.`,
      evidence: [accountUrl, profileAsset.url, comparable.url],
    });

    if (!handleMatches) {
      findings.push({
        area: `${social.platform} naming`,
        status: "unchecked",
        detail: `The ${social.platform} page copy available to the automated check did not expose the company name. Platform login walls and restricted metadata make this inconclusive, so it is not recorded as an inconsistency.`,
        evidence: [accountUrl],
      });
    }
  }

  if (!input.socials.length) {
    // Not finding an account on a homepage is not the same as a company
    // having none, and most companies link their accounts from a footer we
    // may never have reached. Only a completed open-web search is grounds for
    // saying so to them.
    findings.push(input.searchedForAccounts
      ? {
        area: "Social presence",
        status: "missing",
        detail: "No social accounts were found for this company on its website or through an open web search.",
        evidence: input.siteUrl ? [input.siteUrl] : [],
      }
      : {
        area: "Social presence",
        status: "unchecked",
        detail: "No social accounts were linked from the pages that were read, and no wider search was run, so the company's social presence was not assessed.",
        evidence: input.siteUrl ? [input.siteUrl] : [],
      });
  }
  return findings;
}

/**
 * Checks the bare domain and the www host separately. Configuring one and
 * leaving the other is a common oversight that silently loses visitors who type
 * the address the other way.
 */
export async function checkDomainVariants(domain: string): Promise<DomainVariant[]> {
  const bare = domain.replace(/^www\./, "");
  const hosts = [bare, `www.${bare}`];
  const results: DomainVariant[] = [];

  for (const host of hosts) {
    const url = `https://${host}/`;
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(12_000),
      });
      const location = response.headers.get("location");
      await response.body?.cancel();
      const redirecting = response.status >= 300 && response.status < 400;
      results.push({
        host,
        url,
        status: response.status,
        ok: response.status < 400,
        redirectsTo: redirecting && location ? absolute(location, url) : null,
        note: redirecting && location
          ? `Redirects to ${absolute(location, url)}`
          : response.status < 400
            ? "Serves the site directly"
            : `Responded ${response.status}`,
      });
    } catch (error) {
      results.push({
        host,
        url,
        status: null,
        ok: false,
        redirectsTo: null,
        note: `Did not respond (${error instanceof Error ? error.message.slice(0, 80) : "connection failed"})`,
      });
    }
  }
  return results;
}

/** A plain-language finding about the www and bare domain configuration. */
export function domainVariantFinding(variants: DomainVariant[]) {
  const bare = variants.find((entry) => !entry.host.startsWith("www."));
  const www = variants.find((entry) => entry.host.startsWith("www."));
  if (!bare || !www) return null;
  if (bare.ok && www.ok) return null;
  if (bare.ok && !www.ok) {
    return `The website answers on ${bare.host} but not on ${www.host}, so anyone typing the www address reaches an error. This is a DNS or server configuration gap, not a design problem, and it is quick to fix.`;
  }
  if (!bare.ok && www.ok) {
    return `The website answers on ${www.host} but not on the bare ${bare.host}, so anyone typing the address without www reaches an error. Most people type it without www.`;
  }
  return `Neither ${bare.host} nor ${www.host} served a page when checked, so the website may be down.`;
}
