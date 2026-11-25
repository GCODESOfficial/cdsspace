/**
 * Stands in for the live web while the hunt is tested.
 *
 * The pages are the real shape of the Yesway case: their own contact page
 * carries rewards@yesway.com, and a search for their domain reaches an
 * unrelated WordPress author listing whose only address belongs to the author.
 */
type Page = { url: string; html: string; text: string; links: string[] };

const PAGES: Record<string, Page> = {
  "https://yesway.com/": {
    url: "https://yesway.com/",
    html: '<a href="https://yesway.com/contact/">Contact</a>',
    text: "Yesway",
    links: ["https://yesway.com/contact/"],
  },
  "https://yesway.com/contact/": {
    url: "https://yesway.com/contact/",
    html: "<p>rewards@yesway.com</p><p>storehelp2019@gmail.com</p>",
    text: "rewards@yesway.com storehelp2019@gmail.com",
    links: [],
  },
  // Their own Facebook page, served the way Facebook really serves it: the
  // address escaped inside embedded JSON, which is what made it invisible.
  "https://www.facebook.com/YeswayStores/about": {
    url: "https://www.facebook.com/YeswayStores/about",
    html: '<script>{"text":"customerservice\\u0040yesway.com"},"field_type":"profile_email"}</script>',
    text: "Yesway",
    links: [],
  },
  // A different company's page, to prove facebook.com is not trusted wholesale.
  "https://www.facebook.com/SomeoneElse/about": {
    url: "https://www.facebook.com/SomeoneElse/about",
    html: '<script>{"text":"stranger\\u0040someoneelse.com"},"field_type":"profile_email"}</script>',
    text: "Someone Else",
    links: [],
  },
  "https://veradentalprostheses.com/author/osmani-tele1985gmail-com/": {
    url: "https://veradentalprostheses.com/author/osmani-tele1985gmail-com/",
    html: "<p>osmani.tele1985@gmail.com</p><p>info@yesway.com</p>",
    text: "osmani.tele1985@gmail.com info@yesway.com",
    links: [],
  },
};

export async function fetchPublicPage(url: string): Promise<Page> {
  const page = PAGES[url];
  if (!page) throw new Error(`no stub page for ${url}`);
  return page;
}

export async function searchOpenWeb(_query: string, _limit?: number) {
  return [
    {
      url: "https://veradentalprostheses.com/author/osmani-tele1985gmail-com/",
      title: "osmani.tele1985@gmail.com, Author",
      description: "Posts by osmani.tele1985@gmail.com",
      domain: "veradentalprostheses.com",
    },
  ];
}

/**
 * Also exported by the real module. The hunt never reaches them, but the whole
 * module graph is bundled, so they have to exist. They throw rather than
 * returning something, so a test that starts depending on them fails loudly
 * instead of quietly passing against a stub.
 */
export function isSocialHost(_host: string): boolean {
  throw new Error("isSocialHost is not stubbed for this test.");
}
export function normalizeDomain(_value: string): string | null {
  throw new Error("normalizeDomain is not stubbed for this test.");
}
export async function researchPublicSite(): Promise<never> {
  throw new Error("researchPublicSite is not stubbed for this test.");
}

/**
 * robots.txt and sitemap.xml, as the crawler asks for them.
 *
 * No robots file and no sitemap, which is the common case and the one that
 * means "nothing is forbidden". The crawl then follows links, which is what
 * these tests are about.
 */
export async function fetchPublicText(url: string): Promise<string> {
  if (/robots\.txt$|sitemap\.xml$/i.test(url)) throw new Error("not found");
  const page = PAGES[url];
  if (!page) throw new Error(`no stub page for ${url}`);
  return page.text;
}
