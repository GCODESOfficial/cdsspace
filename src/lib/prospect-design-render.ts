import type { Browser, Page } from "puppeteer";
import type { PageMeasurements } from "@/lib/prospect-design-review";

/**
 * Opens a website in a real browser, at desktop and phone size, measures the
 * rendered page and takes the screenshots the design review looks at.
 *
 * Each site gets its own private browser context, nothing it downloads is kept,
 * and requests to private network addresses are refused, because these are
 * other people's pages being opened by us.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const PHONE_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?|\[?f[cd])/i;

/** Runs inside the page, so it can only use what the browser provides. */
function measurePage(): PageMeasurements {
  const parse = (value: string) => {
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  };
  const luminance = (c: { r: number; g: number; b: number }) => {
    const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  };
  // The solid colour behind an element. Null over an image or gradient, where
  // no single ratio is true, so that text is left out rather than guessed at.
  const backgroundOf = (element: Element) => {
    let node: Element | null = element;
    while (node) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null;
      const colour = parse(style.backgroundColor);
      if (colour && colour.a >= 0.99) return colour;
      if (colour && colour.a > 0) return null;
      if (["absolute", "fixed"].includes(style.position) && node !== element) return null;
      node = node.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.1;
  };
  // Text laid over a photo or video has the page's colour behind it in the
  // styles, but not on screen. No ratio is true there, so it is not measured.
  const overImagery = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
      // Off screen, elementsFromPoint sees nothing. Any imagery in the same
      // positioned section is enough to leave it out.
      const section = element.closest("section,header,[class*=hero],[class*=banner],[class*=slide]");
      return Boolean(section?.querySelector("img,video,canvas,picture"));
    }
    return document.elementsFromPoint(x, y).some((node) => ["IMG", "VIDEO", "CANVAS", "PICTURE"].includes(node.tagName) || getComputedStyle(node).backgroundImage !== "none");
  };
  const ownText = (element: Element) => Array.from(element.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent || "")
    .join(" ").replace(/\s+/g, " ").trim();

  const families = new Map<string, number>();
  const sizes = new Map<number, number>();
  let textElements = 0, contrastChecked = 0, contrastFailures = 0, paragraphs = 0, allCapsParagraphs = 0, badLineHeight = 0, smallBodyText = 0;
  let worstContrast: number | null = null;

  for (const element of Array.from(document.body.querySelectorAll("*")).slice(0, 6000)) {
    if (["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "OPTION"].includes(String(element.nodeName).toUpperCase())) continue;
    const text = ownText(element);
    if (text.length < 3 || !visible(element)) continue;
    textElements += 1;
    const style = getComputedStyle(element);
    const px = parseFloat(style.fontSize) || 16;
    const family = style.fontFamily.split(",")[0].replace(/["']/g, "").trim().toLowerCase();
    families.set(family, (families.get(family) || 0) + 1);
    sizes.set(Math.round(px), (sizes.get(Math.round(px)) || 0) + 1);

    const foreground = parse(style.color);
    const background = overImagery(element) ? null : backgroundOf(element);
    if (foreground && foreground.a >= 0.99 && background && !element.closest("[disabled],[aria-disabled=true]")) {
      const a = luminance(foreground);
      const b = luminance(background);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const bold = Number(style.fontWeight) >= 700;
      const large = px >= 24 || (px >= 18.66 && bold);
      contrastChecked += 1;
      if (ratio < (large ? 3 : 4.5)) {
        contrastFailures += 1;
        const rounded = Math.round(ratio * 10) / 10;
        if (worstContrast === null || rounded < worstContrast) worstContrast = rounded;
      }
    }

    if (text.length >= 60) {
      paragraphs += 1;
      const letters = text.replace(/[^\p{L}]/gu, "");
      const upper = letters.replace(/[^\p{Lu}]/gu, "");
      if (style.textTransform === "uppercase" || (letters.length >= 40 && upper.length / letters.length > 0.85)) allCapsParagraphs += 1;
      const lineHeight = parseFloat(style.lineHeight);
      // Body sizes only: display type is meant to be set tighter.
      if (Number.isFinite(lineHeight) && px <= 20) {
        const ratio = lineHeight / px;
        if (ratio < 1.2 || ratio > 2.2) badLineHeight += 1;
      }
      // Legal lines and footers are small everywhere, on purpose.
      if (px < 14 && !element.closest("footer,small,[class*=footnote],[class*=legal],[class*=disclaimer]")) smallBodyText += 1;
    }
  }

  // WCAG 2.5.8: a target under 24px only fails when another target intrudes on
  // the 24px space around it. Off-screen menus and inline links do not count.
  const rects = Array.from(document.body.querySelectorAll("a[href],button,[role=button],input:not([type=hidden]),select"))
    .filter((element) => visible(element) && !element.closest("p"))
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.right > 0 && rect.left < window.innerWidth)
    .slice(0, 400);
  const targets = rects.length;
  let smallTargets = 0;
  rects.forEach((rect, index) => {
    if (rect.width >= 24 && rect.height >= 24) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const crowded = rects.some((other, otherIndex) => otherIndex !== index
      && other.left < cx + 12 && other.right > cx - 12 && other.top < cy + 12 && other.bottom > cy - 12);
    if (crowded) smallTargets += 1;
  });

  const headings = Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).filter(visible).map((h) => Number(h.tagName[1]));
  let skippedHeadingLevels = false;
  for (let index = 1; index < headings.length; index += 1) if (headings[index] > headings[index - 1] + 1) skippedHeadingLevels = true;

  let stretchedImages = 0;
  for (const image of Array.from(document.images)) {
    const rect = image.getBoundingClientRect();
    if (rect.top > window.innerHeight * 1.5 || rect.width < 200 || rect.height < 100 || !visible(image) || !image.naturalWidth) continue;
    if (/\.svg(\?|$)/i.test(image.currentSrc)) continue;
    if (Math.max(rect.width / image.naturalWidth, rect.height / image.naturalHeight) > 1.4) stretchedImages += 1;
  }

  // A font or size only counts when it is really in use, not one stray label.
  const inUse = (tally: Map<unknown, number>) => Array.from(tally.values()).filter((count) => count >= Math.max(2, textElements * 0.02)).length;
  return {
    textElements, contrastChecked, contrastFailures, worstContrast,
    paragraphs, allCapsParagraphs, badLineHeight, smallBodyText,
    overflowsSideways: document.documentElement.scrollWidth > window.innerWidth + 4,
    targets, smallTargets,
    h1Count: document.querySelectorAll("h1").length,
    skippedHeadingLevels,
    hasLandmarks: Boolean(document.querySelector("main,[role=main]") && document.querySelector("nav,[role=navigation],header,[role=banner]")),
    fontFamilies: inUse(families),
    fontSizes: inUse(sizes),
    stretchedImages,
    title: document.title.slice(0, 160),
  };
}

/** Clicks through a consent banner, which would otherwise be all the review sees. */
function dismissConsent() {
  const words = /^(accept( all)?( cookies)?|allow( all)?( cookies)?|agree|i agree|got it|ok|okay|alle akzeptieren|akzeptieren|accepter|tout accepter|aceptar( todo)?|accetta( tutti)?)$/i;
  const buttons = Array.from(document.querySelectorAll("button,a[role=button],[role=button],input[type=button],input[type=submit]")) as HTMLElement[];
  const match = buttons.find((button) => words.test((button.innerText || (button as HTMLInputElement).value || "").trim()));
  if (match) match.click();
  return Boolean(match);
}

async function openAt(browser: Browser, url: string, size: { width: number; height: number }, agent: string, mobile: boolean) {
  const context = await browser.createBrowserContext();
  const page: Page = await context.newPage();
  await page.setUserAgent(agent);
  // Script runners wrap functions in a __name helper that the page does not have.
  await page.evaluateOnNewDocument("window.__name = (fn) => fn;");
  await page.setViewport({ ...size, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    try {
      const target = new URL(request.url());
      const allowed = ["http:", "https:", "data:", "blob:"].includes(target.protocol) && !PRIVATE_HOST.test(target.hostname);
      if (allowed) void request.continue().catch(() => undefined);
      else void request.abort().catch(() => undefined);
    } catch {
      void request.abort().catch(() => undefined);
    }
  });
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForNetworkIdle({ idleTime: 800, timeout: 8_000 }).catch(() => undefined);
  if (await page.evaluate(dismissConsent).catch(() => false)) await new Promise((resolve) => setTimeout(resolve, 900));
  await new Promise((resolve) => setTimeout(resolve, 900));
  return { context, page, status: response?.status() ?? 0 };
}

export type RenderedSite = {
  status: number;
  finalUrl: string;
  desktop: PageMeasurements;
  mobile: PageMeasurements;
  desktopJpeg: Buffer;
  mobileJpeg: Buffer;
};

/** A page that redirects as it loads destroys the first attempt: try once more. */
export async function renderSite(browser: Browser, url: string): Promise<RenderedSite> {
  try {
    return await renderOnce(browser, url);
  } catch (error) {
    if (!/context was destroyed|detached|navigation/i.test(error instanceof Error ? error.message : "")) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return renderOnce(browser, url);
  }
}

async function renderOnce(browser: Browser, url: string): Promise<RenderedSite> {
  const wide = await openAt(browser, url, DESKTOP, AGENT, false);
  try {
    const desktop = await wide.page.evaluate(measurePage);
    const desktopJpeg = Buffer.from(await wide.page.screenshot({ type: "jpeg", quality: 70 }));
    const finalUrl = wide.page.url();
    const narrow = await openAt(browser, finalUrl, PHONE, PHONE_AGENT, true);
    try {
      const mobile = await narrow.page.evaluate(measurePage);
      const mobileJpeg = Buffer.from(await narrow.page.screenshot({ type: "jpeg", quality: 60 }));
      return { status: wide.status, finalUrl, desktop, mobile, desktopJpeg, mobileJpeg };
    } finally {
      await narrow.context.close().catch(() => undefined);
    }
  } finally {
    await wide.context.close().catch(() => undefined);
  }
}
