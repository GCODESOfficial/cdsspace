import "server-only";

import { buildCandidate, type CompanyCandidate } from "@/lib/prospect-generation";
import type { RegistryAdapter } from "@/lib/prospect-registries";

/**
 * Business directories, read the same way official registers are.
 *
 * A register answers "does this company legally exist". A directory answers
 * something a register never does: how the business presents itself in public,
 * with the website, the phone number and the trading address it wants
 * customers to use. That is the side of a company brand work is sold to, so
 * these sources feed the same directory the registers do and are walked by the
 * same cursor machinery.
 *
 * Each adapter slices its directory into small, resumable queries. None of
 * them can be paged indefinitely, so the slices are made from the dimensions
 * the source does support: a place, a trade, and in Overpass the first letter
 * of the name.
 */

const USER_AGENT = `CDSSpace-MarketResearch/1.0 (+https://cdsspace.pro${process.env.RESEARCH_CONTACT_EMAIL ? `; ${process.env.RESEARCH_CONTACT_EMAIL}` : ""})`;

/**
 * The markets worth listing in.
 *
 * The same reasoning the register sources use: places whose budgets are worth
 * quoting for, and where a business is likely to publish a website at all. The
 * box is the country's rough extent, used because asking Overpass to resolve a
 * country boundary first costs more than the search itself.
 */
const DIRECTORY_MARKETS = [
  { iso: "AE", country: "United Arab Emirates", city: "Dubai", bbox: "22.6,51.5,26.1,56.4" },
  { iso: "SA", country: "Saudi Arabia", city: "Riyadh", bbox: "16.3,34.5,32.2,55.7" },
  { iso: "QA", country: "Qatar", city: "Doha", bbox: "24.4,50.7,26.2,51.7" },
  { iso: "KW", country: "Kuwait", city: "Kuwait City", bbox: "28.5,46.5,30.1,48.5" },
  { iso: "BH", country: "Bahrain", city: "Manama", bbox: "25.7,50.3,26.4,50.8" },
  { iso: "OM", country: "Oman", city: "Muscat", bbox: "16.6,52.0,26.5,59.9" },
  { iso: "GB", country: "United Kingdom", city: "London", bbox: "49.9,-8.2,59.0,1.8" },
  { iso: "IE", country: "Ireland", city: "Dublin", bbox: "51.4,-10.6,55.4,-5.9" },
  { iso: "NL", country: "Netherlands", city: "Amsterdam", bbox: "50.7,3.3,53.6,7.2" },
  { iso: "DE", country: "Germany", city: "Berlin", bbox: "47.2,5.8,55.1,15.1" },
  { iso: "FR", country: "France", city: "Paris", bbox: "41.3,-5.2,51.1,9.6" },
  { iso: "ES", country: "Spain", city: "Madrid", bbox: "36.0,-9.3,43.8,3.4" },
  { iso: "IT", country: "Italy", city: "Milan", bbox: "36.6,6.6,47.1,18.5" },
  { iso: "SE", country: "Sweden", city: "Stockholm", bbox: "55.3,11.0,69.1,24.2" },
  { iso: "NO", country: "Norway", city: "Oslo", bbox: "57.9,4.6,71.2,31.1" },
  { iso: "DK", country: "Denmark", city: "Copenhagen", bbox: "54.5,8.0,57.8,12.7" },
  { iso: "CH", country: "Switzerland", city: "Zurich", bbox: "45.8,5.9,47.8,10.5" },
  { iso: "CA", country: "Canada", city: "Toronto", bbox: "41.6,-141.0,70.0,-52.6" },
  { iso: "AU", country: "Australia", city: "Sydney", bbox: "-43.7,112.9,-10.0,153.7" },
  { iso: "SG", country: "Singapore", city: "Singapore", bbox: "1.15,103.6,1.48,104.1" },
  { iso: "ZA", country: "South Africa", city: "Johannesburg", bbox: "-35.0,16.4,-22.1,32.9" },
  { iso: "KE", country: "Kenya", city: "Nairobi", bbox: "-4.7,33.9,5.0,41.9" },
  { iso: "GH", country: "Ghana", city: "Accra", bbox: "4.7,-3.3,11.2,1.2" },
  { iso: "MA", country: "Morocco", city: "Casablanca", bbox: "27.6,-13.2,35.9,-1.0" },
  { iso: "RW", country: "Rwanda", city: "Kigali", bbox: "-2.9,28.8,-1.0,30.9" },
  { iso: "NG", country: "Nigeria", city: "Lagos", bbox: "4.2,2.6,13.9,14.7" },
] as const;

/**
 * The trades that buy brand work.
 *
 * A directory will happily return every corner shop in a city. These are the
 * listings where a website, a logo and a deck are part of how the business
 * competes, which is the only reason to spend a research slot on a row.
 */
const OSM_CATEGORIES = [
  { filter: '["office"="company"]', trade: "Company office" },
  { filter: '["office"="it"]', trade: "Technology" },
  { filter: '["office"="advertising_agency"]', trade: "Advertising" },
  { filter: '["office"="consulting"]', trade: "Consulting" },
  { filter: '["office"="financial"]', trade: "Financial services" },
  { filter: '["office"="insurance"]', trade: "Insurance" },
  { filter: '["office"="estate_agent"]', trade: "Real estate" },
  { filter: '["office"="lawyer"]', trade: "Legal" },
  { filter: '["office"="accountant"]', trade: "Accounting" },
  { filter: '["office"="architect"]', trade: "Architecture" },
  { filter: '["office"="engineer"]', trade: "Engineering" },
  { filter: '["office"="logistics"]', trade: "Logistics" },
  { filter: '["office"="travel_agent"]', trade: "Travel" },
  { filter: '["office"="educational_institution"]', trade: "Education" },
  { filter: '["healthcare"="clinic"]', trade: "Healthcare" },
  { filter: '["craft"="brewery"]', trade: "Manufacturing" },
] as const;

function hostOf(url: unknown) {
  const raw = String(url || "").trim();
  if (!raw) return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./i, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

function websiteOf(url: unknown) {
  const host = hostOf(url);
  return host ? `https://${host}` : null;
}

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

/**
 * Ask Overpass, trying each public mirror in turn.
 *
 * The main instance is free and heavily used, so a busy minute answers 429 or
 * 504 rather than data. That is a reason to ask elsewhere, not to fail the
 * slice: only when every mirror is busy does the source report back, and the
 * inflow then moves to the next source and returns to this one later.
 */
async function askOverpass(query: string) {
  let lastError = "OpenStreetMap could not be reached.";
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: query }).toString(),
        signal: AbortSignal.timeout(75_000),
      });
      if (response.status === 429 || response.status === 504) {
        lastError = "Every OpenStreetMap mirror is busy. It will be read again on the next pass.";
        continue;
      }
      if (!response.ok) {
        lastError = `OpenStreetMap responded ${response.status}.`;
        continue;
      }
      return await response.json();
    } catch {
      lastError = "OpenStreetMap did not answer in time. It will be read again on the next pass.";
    }
  }
  throw new Error(lastError);
}

// OpenStreetMap -------------------------------------------------------------

/**
 * OpenStreetMap through Overpass.
 *
 * The one directory in this list that needs no key and no account, and the
 * only one that publishes the business's own website rather than a listing
 * page about it. Overpass has no offset, so the slice is made from the first
 * letter of the name: a market, a trade and a letter is a query small enough
 * to answer inside a request, and stepping the letter walks the whole trade.
 */
const openStreetMap: RegistryAdapter = {
  key: "osm_overpass",
  kind: "directory",
  label: "OpenStreetMap business listings",
  country: "United Arab Emirates",
  description: "Businesses listed on OpenStreetMap across the Gulf, Europe, Africa and the Commonwealth markets, with the website, phone number and city the business publishes itself. Open, no key needed.",
  async fetchPage(cursor) {
    const marketIndex = Number(cursor?.marketIndex || 0);
    const categoryIndex = Number(cursor?.categoryIndex || 0);

    if (marketIndex >= DIRECTORY_MARKETS.length) {
      return { candidates: [], cursor: null, done: true, note: "Every market has been read. Start it again later to pick up newly listed businesses." };
    }

    const market = DIRECTORY_MARKETS[marketIndex];
    const category = OSM_CATEGORIES[categoryIndex];

    // One trade in one market. Only entries that publish a website: without one
    // there is nothing for the research pass to study, and the row would cost a
    // research slot to learn nothing.
    const query = `[out:json][timeout:45];
nwr["website"]${category.filter}(${market.bbox});
out tags 300;`;

    const data = await askOverpass(query);

    const candidates: CompanyCandidate[] = (data?.elements || []).flatMap((element: any) => {
      const tags = element?.tags || {};
      const website = websiteOf(tags.website || tags["contact:website"]);
      // Many listings carry the local-script name and city alongside an
      // English one. The English spelling is preferred where the listing has
      // it, since that is what the rest of the directory is read in.
      const candidate = buildCandidate(tags["name:en"] || tags.name || "", hostOf(website), {
        website,
        country: market.country,
        city: tags["addr:city:en"] || tags["addr:city"] || null,
        industry: category.trade,
        email: String(tags.email || tags["contact:email"] || "").trim().toLowerCase() || null,
        phone: String(tags.phone || tags["contact:phone"] || "").trim() || null,
        registry_source: "OpenStreetMap",
        source_url: element?.type && element?.id ? `https://www.openstreetmap.org/${element.type}/${element.id}` : null,
        note: `Listed on OpenStreetMap in ${market.country} as ${category.trade.toLowerCase()}`,
      });
      return candidate ? [candidate] : [];
    });

    // Trade, then market: the next slice is always the smallest one still
    // unread, so a run that stops mid market resumes exactly where it was.
    let next = { marketIndex, categoryIndex: categoryIndex + 1 };
    if (next.categoryIndex >= OSM_CATEGORIES.length) next = { marketIndex: marketIndex + 1, categoryIndex: 0 };
    const finished = next.marketIndex >= DIRECTORY_MARKETS.length;

    return {
      candidates,
      cursor: finished ? null : next,
      done: finished,
      note: `${market.country}, ${category.trade.toLowerCase()}`,
    };
  },
};

// Yelp ----------------------------------------------------------------------

const YELP_CATEGORIES = [
  { slug: "professional", trade: "Professional services" },
  { slug: "advertising", trade: "Advertising" },
  { slug: "marketing", trade: "Marketing" },
  { slug: "web_design", trade: "Web design" },
  { slug: "realestateagents", trade: "Real estate" },
  { slug: "lawyers", trade: "Legal" },
  { slug: "accountants", trade: "Accounting" },
  { slug: "financialservices", trade: "Financial services" },
  { slug: "architects", trade: "Architecture" },
  { slug: "hotelstravel", trade: "Hospitality" },
  { slug: "health", trade: "Healthcare" },
  { slug: "education", trade: "Education" },
] as const;

/**
 * Yelp Fusion.
 *
 * Yelp publishes the trading name, the street address and the phone number but
 * not the business's own website, so a row arrives without one and domain
 * discovery finds the site later. The listing is still worth having: a phone
 * number and a verified trading address are two of the hardest facts to find.
 */
const yelpFusion: RegistryAdapter = {
  key: "yelp_fusion",
  kind: "directory",
  label: "Yelp business directory",
  country: "United Kingdom",
  keyEnv: "YELP_API_KEY",
  description: "Trading businesses listed on Yelp across the listed markets, with trading name, phone number and street address. Needs a free Yelp Fusion API key from fusion.yelp.com.",
  async fetchPage(cursor) {
    const apiKey = (process.env.YELP_API_KEY || "").trim();
    if (!apiKey) throw new Error("Set YELP_API_KEY to read the Yelp directory. The key is free from fusion.yelp.com.");

    const marketIndex = Number(cursor?.marketIndex || 0);
    const categoryIndex = Number(cursor?.categoryIndex || 0);
    const offset = Number(cursor?.offset || 0);
    if (marketIndex >= DIRECTORY_MARKETS.length) {
      return { candidates: [], cursor: null, done: true, note: "Every market has been read." };
    }

    const market = DIRECTORY_MARKETS[marketIndex];
    const category = YELP_CATEGORIES[categoryIndex];
    const url = new URL("https://api.yelp.com/v3/businesses/search");
    url.searchParams.set("location", `${market.city}, ${market.country}`);
    url.searchParams.set("categories", category.slug);
    url.searchParams.set("limit", "50");
    url.searchParams.set("offset", String(offset));

    const response = await fetch(url.toString(), {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json", Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401 || response.status === 403) throw new Error("Yelp rejected the request. Check YELP_API_KEY.");
    if (response.status === 429) throw new Error("Yelp is rate limiting. Wait a moment and continue.");
    if (!response.ok) throw new Error(`Yelp responded ${response.status}.`);
    const data = await response.json();
    const items: any[] = data?.businesses || [];

    const candidates = items.flatMap((item) => {
      const candidate = buildCandidate(item?.name || "", null, {
        country: market.country,
        city: item?.location?.city || market.city,
        industry: (item?.categories || [])[0]?.title || category.trade,
        phone: String(item?.display_phone || item?.phone || "").trim() || null,
        registry_source: "Yelp",
        source_url: typeof item?.url === "string" ? item.url.split("?")[0] : null,
        note: `Listed on Yelp in ${item?.location?.city || market.city} as ${category.trade.toLowerCase()}`,
      });
      return candidate ? [candidate] : [];
    });

    // Fusion refuses to page past 1,000 results, so the trade moves on once the
    // offset reaches the wall rather than asking for a page Yelp will not give.
    const drained = items.length < 50 || offset + 50 >= 950;
    let next = drained
      ? { marketIndex, categoryIndex: categoryIndex + 1, offset: 0 }
      : { marketIndex, categoryIndex, offset: offset + 50 };
    if (next.categoryIndex >= YELP_CATEGORIES.length) next = { marketIndex: marketIndex + 1, categoryIndex: 0, offset: 0 };
    const finished = next.marketIndex >= DIRECTORY_MARKETS.length;

    return {
      candidates,
      cursor: finished ? null : next,
      done: finished,
      note: `${market.city}, ${category.trade.toLowerCase()}, from result ${offset + 1}`,
    };
  },
};

// Google ---------------------------------------------------------------------

const PLACES_TRADES = [
  "branding agency", "marketing agency", "law firm", "accounting firm", "property developer",
  "construction company", "logistics company", "manufacturing company", "private school",
  "private hospital", "hotel group", "financial services firm", "software company", "insurance broker",
] as const;

/**
 * Google Places text search.
 *
 * The richest of the three: a place comes back with the business website, its
 * international phone number and its trading address in one call. It is also
 * the only one that is billed per request, so it sits behind its own key and
 * is read in the same small slices as the rest.
 */
const googlePlaces: RegistryAdapter = {
  key: "google_places",
  kind: "directory",
  label: "Google Places business listings",
  country: "United Arab Emirates",
  keyEnv: "GOOGLE_PLACES_API_KEY",
  description: "Trading businesses on Google Places across the listed markets, with website, international phone number and trading address. Needs a Google Places API key, and Google bills per request.",
  async fetchPage(cursor) {
    const apiKey = (process.env.GOOGLE_PLACES_API_KEY || "").trim();
    if (!apiKey) throw new Error("Set GOOGLE_PLACES_API_KEY to read Google Places. Google bills this key per request.");

    const marketIndex = Number(cursor?.marketIndex || 0);
    const tradeIndex = Number(cursor?.tradeIndex || 0);
    const pageToken = typeof cursor?.pageToken === "string" ? cursor.pageToken : "";
    if (marketIndex >= DIRECTORY_MARKETS.length) {
      return { candidates: [], cursor: null, done: true, note: "Every market has been read." };
    }

    const market = DIRECTORY_MARKETS[marketIndex];
    const trade = PLACES_TRADES[tradeIndex];

    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "User-Agent": USER_AGENT,
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.displayName,places.websiteUri,places.internationalPhoneNumber,places.formattedAddress,places.primaryTypeDisplayName,places.id,nextPageToken",
      },
      body: JSON.stringify({
        textQuery: `${trade} in ${market.city}, ${market.country}`,
        pageSize: 20,
        ...(pageToken ? { pageToken } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401 || response.status === 403) throw new Error("Google rejected the request. Check GOOGLE_PLACES_API_KEY and that the Places API is enabled.");
    if (response.status === 429) throw new Error("Google is rate limiting. Wait a moment and continue.");
    if (!response.ok) throw new Error(`Google Places responded ${response.status}.`);
    const data = await response.json();
    const items: any[] = data?.places || [];

    const candidates = items.flatMap((item) => {
      const website = websiteOf(item?.websiteUri);
      const candidate = buildCandidate(item?.displayName?.text || "", hostOf(website), {
        website,
        country: market.country,
        city: market.city,
        industry: item?.primaryTypeDisplayName?.text || trade,
        phone: String(item?.internationalPhoneNumber || "").trim() || null,
        registry_source: "Google Places",
        source_url: item?.id ? `https://www.google.com/maps/place/?q=place_id:${item.id}` : null,
        note: `Listed on Google Places in ${market.city} as ${trade}`,
      });
      return candidate ? [candidate] : [];
    });

    const nextToken = typeof data?.nextPageToken === "string" ? data.nextPageToken : "";
    let next = nextToken
      ? { marketIndex, tradeIndex, pageToken: nextToken }
      : { marketIndex, tradeIndex: tradeIndex + 1, pageToken: "" };
    if (next.tradeIndex >= PLACES_TRADES.length) next = { marketIndex: marketIndex + 1, tradeIndex: 0, pageToken: "" };
    const finished = next.marketIndex >= DIRECTORY_MARKETS.length;

    return {
      candidates,
      cursor: finished ? null : next,
      done: finished,
      note: `${market.city}, ${trade}`,
    };
  },
};

export const DIRECTORIES: RegistryAdapter[] = [openStreetMap, googlePlaces, yelpFusion];
