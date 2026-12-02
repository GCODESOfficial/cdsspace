import "server-only";

/**
 * Which social link is actually an account, and what is really on it.
 *
 * A website carries two kinds of social link that look alike to a scraper: the
 * company's account, and a piece of content embedded from it. A YouTube embed
 * is a video player, not a channel, and reading one and finding no profile
 * picture says nothing at all about the channel. Reporting that as "no profile
 * image" is how a prospect is told something about their own brand that they
 * can see with their own eyes is untrue, so this module exists to make the
 * distinction before any finding is written.
 *
 * The rule throughout: a finding of "missing" requires positive evidence of
 * absence. Anything we could not read stays unchecked and never reaches a
 * client.
 */

const BROWSER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * What an account page looks like on each platform.
 *
 * Everything else, a video, a post, a share link, a tracking intent, belongs
 * to an account but is not one.
 */
const ACCOUNT_PATH: Record<string, RegExp> = {
  youtube: /^\/(?:@[\w.-]+|c\/[\w.-]+|channel\/UC[\w-]{20,}|user\/[\w.-]+)\/?$/i,
  facebook: /^\/(?!plugins\/|sharer|share\.php|dialog\/|events\/|photo|video)[\w.-]+\/?$/i,
  instagram: /^\/(?!p\/|reel\/|reels\/|stories\/|explore\/)[\w.-]+\/?$/i,
  twitter: /^\/(?!intent\/|share|hashtag\/|i\/|home$)[\w.]+(?:\/)?$/i,
  linkedin: /^\/(?:company|school|showcase|in)\/[\w%.-]+\/?$/i,
  tiktok: /^\/@[\w.-]+\/?$/i,
  pinterest: /^\/(?!pin\/)[\w.-]+\/?$/i,
};

/** True when this link is the account itself rather than something it published. */
export function isAccountUrl(platform: string, url: string): boolean {
  try {
    const parsed = new URL(url);
    const pattern = ACCOUNT_PATH[platform];
    if (!pattern) return true;
    return pattern.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Turns a link to a piece of content back into the account that published it.
 *
 * YouTube answers this for free and without a key through oEmbed, which is the
 * only reason an embedded video can be rescued rather than discarded. Nothing
 * else is guessed: a platform that will not tell us returns null, and a link
 * we cannot place is dropped rather than recorded as an account.
 */
export async function resolveSocialAccount(input: { platform: string; url: string }): Promise<string | null> {
  if (isAccountUrl(input.platform, input.url)) return canonical(input.platform, input.url);
  if (input.platform !== "youtube") return null;

  const videoUrl = youtubeWatchUrl(input.url);
  if (!videoUrl) return null;

  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`,
      { headers: { "User-Agent": BROWSER_AGENT }, signal: AbortSignal.timeout(10_000) },
    );
    if (!response.ok) return null;
    const data = await response.json() as { author_url?: string };
    const author = String(data.author_url || "");
    return author && isAccountUrl("youtube", author) ? canonical("youtube", author) : null;
  } catch {
    return null;
  }
}

function youtubeWatchUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (/(^|\.)youtu\.be$/i.test(parsed.hostname)) {
      const id = parsed.pathname.replace(/^\//, "").split("/")[0];
      return id ? `https://www.youtube.com/watch?v=${id}` : null;
    }
    const embed = parsed.pathname.match(/^\/(?:embed|shorts|v)\/([\w-]{6,})/i)?.[1];
    if (embed) return `https://www.youtube.com/watch?v=${embed}`;
    const watch = parsed.searchParams.get("v");
    if (watch) return `https://www.youtube.com/watch?v=${watch}`;
    return null;
  } catch {
    return null;
  }
}

function canonical(platform: string, url: string) {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    parsed.pathname = parsed.pathname.replace(/\/$/, "") || "/";
    if (platform === "youtube") parsed.hostname = "www.youtube.com";
    return parsed.toString();
  } catch {
    return url;
  }
}

export type ChannelRead = {
  /** The channel's profile picture, when one was actually read. */
  profileImageUrl: string | null;
  /** The channel art across the top of the page. */
  bannerUrl: string | null;
  title: string | null;
  /** Where the answer came from, so a finding can say how it is known. */
  source: "api" | "page";
};

/**
 * Reads a YouTube channel, or admits it could not.
 *
 * Two routes, in order of certainty. The official Data API is exact and
 * answers in one call, and is used whenever YOUTUBE_API_KEY is configured. The
 * channel page is read otherwise: it serves the avatar as og:image and the
 * banner inside its own page data, both of which are the real artwork rather
 * than a guess. Either way, null means we did not learn anything, which is a
 * different thing from the channel having no picture.
 */
export async function readYouTubeChannel(channelUrl: string): Promise<ChannelRead | null> {
  const key = process.env.YOUTUBE_API_KEY;
  if (key) {
    const viaApi = await readChannelFromApi(channelUrl, key).catch(() => null);
    if (viaApi) return viaApi;
  }
  return readChannelFromPage(channelUrl).catch(() => null);
}

async function readChannelFromApi(channelUrl: string, key: string): Promise<ChannelRead | null> {
  const parsed = new URL(channelUrl);
  const path = parsed.pathname.replace(/^\//, "").replace(/\/$/, "");
  const query = path.startsWith("@")
    ? `forHandle=${encodeURIComponent(path)}`
    : path.startsWith("channel/")
      ? `id=${encodeURIComponent(path.slice("channel/".length))}`
      : path.startsWith("user/")
        ? `forUsername=${encodeURIComponent(path.slice("user/".length))}`
        : null;
  if (!query) return null;

  const response = await fetch(
    `https://www.googleapis.com/youtube/v3/channels?part=snippet,brandingSettings&${query}&key=${encodeURIComponent(key)}`,
    { signal: AbortSignal.timeout(10_000) },
  );
  if (!response.ok) return null;
  const data = await response.json() as {
    items?: Array<{
      snippet?: { title?: string; thumbnails?: Record<string, { url?: string }> };
      brandingSettings?: { image?: { bannerExternalUrl?: string } };
    }>;
  };
  const channel = data.items?.[0];
  if (!channel) return null;

  const thumbnails = channel.snippet?.thumbnails || {};
  const profile = thumbnails.high?.url || thumbnails.medium?.url || thumbnails.default?.url || null;
  return {
    profileImageUrl: profile || null,
    bannerUrl: channel.brandingSettings?.image?.bannerExternalUrl || null,
    title: channel.snippet?.title || null,
    source: "api",
  };
}

async function readChannelFromPage(channelUrl: string): Promise<ChannelRead | null> {
  const response = await fetch(channelUrl, {
    headers: { "User-Agent": BROWSER_AGENT, "Accept-Language": "en-US,en;q=0.9" },
    redirect: "follow",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return null;
  // A channel page runs to a couple of megabytes and the banner sits well
  // past the first million characters, so the whole page is read rather than
  // a slice that would make a channel with artwork look like one without.
  const html = (await response.text()).slice(0, 4_000_000);

  // A channel page that did not load as a channel page proves nothing, so it
  // is treated as unread rather than as a channel without a picture.
  if (!/"channelMetadataRenderer"|"c4TabbedHeaderRenderer"|"pageHeaderRenderer"/.test(html)) return null;

  const profile = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1]
    || html.match(/"avatar":\{"thumbnails":\[\{"url":"([^"]+)"/)?.[1]
    || null;
  const banner = html.match(/"banner":\{"imageBannerViewModel":\{"image":\{"sources":\[\{"url":"([^"]+)"/)?.[1]
    || html.match(/"bannerExternalUrl":"([^"]+)"/)?.[1]
    || html.match(/"bannerRenderer":\{"bannerImage":\{"thumbnails":\[\{"url":"([^"]+)"/)?.[1]
    || null;
  const title = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] || null;

  return {
    profileImageUrl: decodeUnicode(profile),
    bannerUrl: decodeUnicode(banner),
    title,
    source: "page",
  };
}

/** Page data escapes slashes and unicode, so a URL read from it needs unpicking. */
function decodeUnicode(value: string | null) {
  if (!value) return null;
  return value
    .replace(/\\u0026/g, "&")
    .replace(/\\u003d/gi, "=")
    .replace(/\\\//g, "/");
}
