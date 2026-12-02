/**
 * Reaching a prospect where they actually read: WhatsApp and social inboxes.
 *
 * Email is one door, and for a lot of the companies on the checklist it is the
 * slowest one. The research already holds their number and their accounts, so
 * this turns that into links a person can click: open the conversation, with
 * the message and the proposal link already written.
 *
 * Two rules shape everything here. A link is only offered when it will open a
 * real conversation, because a dead wa.me link wastes a chance that does not
 * come twice. And nothing is presented as verified: a social account found by
 * research is shown as found by research, so the sender looks before they
 * send. See the account-resolution notes in prospect-social-accounts.
 */
import parsePhoneNumberFromString from "libphonenumber-js";

export type OutreachPlatform =
  | "whatsapp"
  | "facebook"
  | "instagram"
  | "linkedin"
  | "x"
  | "youtube"
  | "tiktok"
  | "other";

export type OutreachChannel = {
  /** Stable key for lists and for remembering what was used. */
  key: string;
  platform: OutreachPlatform;
  /** "WhatsApp", "Instagram", and so on. */
  label: string;
  /** What is shown: the number as dialled, or the handle. */
  handle: string;
  /** Where the profile or number lives. Always present. */
  profileUrl: string;
  /**
   * Opens a conversation with the message already in the box. Null when the
   * platform gives no way in from outside, in which case the sender opens the
   * profile and pastes.
   */
  messageUrl: string | null;
  /** Where this came from, shown so the sender can judge it. */
  source: string;
};

const PLATFORM_LABELS: Record<OutreachPlatform, string> = {
  whatsapp: "WhatsApp",
  facebook: "Facebook",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  x: "X",
  youtube: "YouTube",
  tiktok: "TikTok",
  other: "Website",
};

/** The platform a link belongs to, from its host. */
export function platformOf(url: string): OutreachPlatform {
  let host = "";
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "other";
  }
  if (host.endsWith("facebook.com") || host === "fb.com" || host === "m.me") return "facebook";
  if (host.endsWith("instagram.com") || host === "ig.me") return "instagram";
  if (host.endsWith("linkedin.com")) return "linkedin";
  if (host === "x.com" || host.endsWith("twitter.com")) return "x";
  if (host.endsWith("youtube.com") || host === "youtu.be") return "youtube";
  if (host.endsWith("tiktok.com")) return "tiktok";
  if (host === "wa.me" || host.endsWith("whatsapp.com")) return "whatsapp";
  return "other";
}

/**
 * The account name in a profile link, or null.
 *
 * Only the shapes that a direct-message link can be built from: a page or
 * profile name. A post, a reel, a video or a share link belongs to an account
 * but is not one, and guessing from it is how outreach reaches a stranger.
 */
function handleFrom(platform: OutreachPlatform, url: string): string | null {
  let path = "";
  try {
    path = new URL(url).pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
  const first = path.split("/").filter(Boolean)[0] || "";
  if (!first) return null;
  if (platform === "facebook") {
    // profile.php?id= pages have no name to address, and the reserved paths
    // are site features rather than accounts.
    if (/^(profile\.php|pages|groups|events|watch|photo|video|sharer|dialog|plugins)$/i.test(first)) return null;
    return /^[\w.-]{3,}$/.test(first) ? first : null;
  }
  if (platform === "instagram") {
    if (/^(p|reel|reels|stories|explore|accounts)$/i.test(first)) return null;
    return /^[\w.]{2,}$/.test(first) ? first : null;
  }
  if (platform === "x") {
    if (/^(i|intent|share|hashtag|home|messages)$/i.test(first)) return null;
    return /^[\w]{2,}$/.test(first) ? first : null;
  }
  if (platform === "tiktok") return first.startsWith("@") ? first.slice(1) : null;
  if (platform === "youtube") return first.startsWith("@") ? first.slice(1) : null;
  if (platform === "linkedin") {
    const parts = path.split("/").filter(Boolean);
    return parts.length >= 2 && /^(company|school|showcase|in)$/i.test(parts[0]) ? parts[1] : null;
  }
  return null;
}

/**
 * A number in the form wa.me needs, or null.
 *
 * wa.me takes digits in international form and nothing else: a local number
 * sent as typed opens a chat with whoever happens to hold that number in the
 * sender's own country. The number is parsed properly and dropped unless it
 * comes out valid, so a link that appears is a link that works.
 */
export function whatsAppDigits(raw: string, countryIso?: string | null): string | null {
  const text = String(raw || "").trim();
  if (!text) return null;
  const iso = String(countryIso || "").trim().toUpperCase();
  const region = /^[A-Z]{2}$/.test(iso) ? (iso as never) : undefined;
  const parsed = text.startsWith("+")
    ? parsePhoneNumberFromString(text)
    : parsePhoneNumberFromString(text, region);
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number.replace(/\D/g, "");
}

/** The number as a person reads it, for the button label. */
export function whatsAppDisplay(raw: string, countryIso?: string | null): string {
  const text = String(raw || "").trim();
  const iso = String(countryIso || "").trim().toUpperCase();
  const region = /^[A-Z]{2}$/.test(iso) ? (iso as never) : undefined;
  const parsed = text.startsWith("+") ? parsePhoneNumberFromString(text) : parsePhoneNumberFromString(text, region);
  return parsed?.isValid() ? parsed.formatInternational() : text;
}

/** A WhatsApp channel for a number, or null when the number cannot be dialled. */
export function whatsAppChannel(input: { phone: string; countryIso?: string | null; source: string; message?: string }): OutreachChannel | null {
  const digits = whatsAppDigits(input.phone, input.countryIso);
  if (!digits) return null;
  const text = String(input.message || "").trim();
  return {
    key: `whatsapp:${digits}`,
    platform: "whatsapp",
    label: "WhatsApp",
    handle: whatsAppDisplay(input.phone, input.countryIso),
    profileUrl: `https://wa.me/${digits}`,
    messageUrl: `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}`,
    source: input.source,
  };
}

/**
 * A channel for a social link.
 *
 * Facebook and Instagram both publish a front door for messaging a page from
 * outside, so those open straight into the conversation. The rest have none,
 * so the profile opens and the message is copied: better than a link that
 * lands somewhere unexpected.
 */
export function socialChannel(input: { url: string; platform?: string | null; source: string }): OutreachChannel | null {
  const url = String(input.url || "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const declared = String(input.platform || "").trim().toLowerCase();
  const platform = declared === "twitter" ? "x" : (declared in PLATFORM_LABELS ? (declared as OutreachPlatform) : platformOf(url));
  if (platform === "other") return null;
  if (platform === "whatsapp") return null;
  const handle = handleFrom(platform, url);
  const messageUrl = handle
    ? platform === "facebook"
      ? `https://m.me/${handle}`
      : platform === "instagram"
        ? `https://ig.me/m/${handle}`
        : null
    : null;
  return {
    key: `${platform}:${handle || url}`,
    platform,
    label: PLATFORM_LABELS[platform],
    handle: handle ? `@${handle}` : url.replace(/^https?:\/\/(www\.)?/, ""),
    profileUrl: url,
    messageUrl,
    source: input.source,
  };
}

/** One channel per destination, numbers first, then the accounts. */
export function dedupeChannels(channels: Array<OutreachChannel | null>): OutreachChannel[] {
  const seen = new Set<string>();
  const kept: OutreachChannel[] = [];
  for (const channel of channels) {
    if (!channel || seen.has(channel.key)) continue;
    seen.add(channel.key);
    kept.push(channel);
  }
  const order: OutreachPlatform[] = ["whatsapp", "instagram", "facebook", "linkedin", "x", "tiktok", "youtube", "other"];
  return kept.sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform));
}

/**
 * The message with the proposal link on its own line.
 *
 * The link is added here rather than written by the model, so it is always the
 * real one and always exactly once.
 */
export function outreachMessageWithLink(message: string, link: string): string {
  const body = String(message || "").trim().replace(/\s*https?:\/\/\S+\s*$/i, "").trim();
  return link ? `${body}\n\n${link}` : body;
}

/** The ISO country code for a stored country, which may be a name or a code. */
export function countryIsoFrom(value: string | null | undefined, names: Array<{ code: string; name: string }>): string | null {
  const text = String(value || "").trim();
  if (!text) return null;
  if (/^[A-Za-z]{2}$/.test(text)) return text.toUpperCase();
  const match = names.find((entry) => entry.name.toLowerCase() === text.toLowerCase());
  return match ? match.code : null;
}
