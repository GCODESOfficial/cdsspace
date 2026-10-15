import "server-only";

/**
 * Facts read straight out of public evidence, with no model involved.
 *
 * The research pass used to hand a company's whole website to a language model
 * and ask it, among much else, what year the company was founded and how many
 * people work there. Those are not judgement calls: a company states them on
 * its own about page, in its schema.org markup, or in the search result that
 * describes it. Reading them here is cheaper, faster, repeatable, and carries
 * the source so a person can check it.
 *
 * Everything in this file is a regular expression over text the pass has
 * already fetched. It costs nothing to run and nothing to repeat.
 */

export interface ExtractedFacts {
  founded_year: number | null;
  employee_count: number | null;
  employee_range: string | null;
  industry: string | null;
  city: string | null;
  /** Where each fact came from, so the panel can show its working. */
  evidence: Record<string, string>;
}

const THIS_YEAR = new Date().getFullYear();

function plausibleYear(value: unknown) {
  const year = Number(value);
  return Number.isFinite(year) && year >= 1700 && year <= THIS_YEAR ? year : null;
}

/**
 * The founding year as the company states it.
 *
 * A copyright notice is deliberately not read: a footer saying 2019 means the
 * site was built then, not that the company started then, and treating it as a
 * founding date has been wrong often enough to be worth excluding outright.
 */
export function foundedYearFrom(text: string): { year: number; evidence: string } | null {
  const patterns: RegExp[] = [
    /\b(?:founded|established|establi?shed|incorporated|set up|started|launched|formed|created|opened|in operation)\s*(?:in|since|on)?\s*(?:the year\s*)?(\d{4})/i,
    // Companies describe their beginnings in prose as often as they state a
    // founding date, and "found its roots in 1964" is the same fact.
    /\b(?:found(?:ed)?\s+its\s+roots|has\s+its\s+roots|roots|origins?|beginnings?|story\s+(?:began|started)|history\s+dates\s+back|dates\s+back|traces\s+its\s+(?:history|origins?))\s*(?:in|to|back\s+to)?\s*(\d{4})/i,
    /\b(?:began|commenced)\s+(?:operations?\s+)?(?:in|back\s+in)\s*(\d{4})/i,
    /\b(?:inception|founding|establishment)\s+(?:in|year)?\s*:?\s*(\d{4})/i,
    /\bsince\s+(\d{4})\b/i,
    /\b(?:serving|trading|operating)\s+(?:\w+\s+){0,4}?since\s+(\d{4})\b/i,
    /\best\.?\s*(\d{4})\b/i,
    /\b(\d{4})\s*[-–]\s*present\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const year = plausibleYear(match?.[1]);
    if (year) {
      const start = Math.max(0, (match!.index || 0) - 60);
      return { year, evidence: text.slice(start, (match!.index || 0) + 90).replace(/\s+/g, " ").trim() };
    }
  }

  // "Over 40 years of experience" dates the company just as well.
  const years = /\b(?:over|more than|almost|nearly)?\s*(\d{1,3})\+?\s*years?\s+of\s+(?:experience|excellence|service|operation|history|expertise)/i.exec(text);
  const span = Number(years?.[1]);
  if (Number.isFinite(span) && span >= 3 && span <= 200) {
    return { year: THIS_YEAR - span, evidence: years![0].replace(/\s+/g, " ").trim() };
  }
  return null;
}

/** Headcount where the company publishes one. */
export function employeesFrom(text: string): { count: number; evidence: string } | null {
  const patterns: RegExp[] = [
    /\b(?:over|more than|above|around|approximately|some|nearly|almost)?\s*([\d][\d,.]{0,9})\s*\+?\s*(?:full[-\s]?time\s+)?(?:employees|staff members|staff|people|professionals|team members|colleagues|workforce)\b/i,
    /\b(?:team|workforce|staff|family)\s+of\s+(?:over|more than|around|approximately|nearly)?\s*([\d][\d,.]{0,9})\s*\+?\b/i,
    /\b(?:we|they)\s+employ\s+(?:over|more than|around|approximately|nearly)?\s*([\d][\d,.]{0,9})\s*\+?\b/i,
    /\bemploys\s+(?:over|more than|around|approximately|nearly)?\s*([\d][\d,.]{0,9})\s*\+?\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const raw = String(match[1]).replace(/[,.](?=\d{3}\b)/g, "");
    const count = Number(raw.replace(/[,.]/g, ""));
    // Below five is usually a sentence about something else; above a million is
    // a misparse rather than a workforce.
    if (Number.isFinite(count) && count >= 5 && count <= 1_000_000) {
      return { count, evidence: match[0].replace(/\s+/g, " ").trim() };
    }
  }
  return null;
}

/** The band a headcount falls into, written the way the directory stores it. */
export function bandForCount(count: number): string {
  if (count < 10) return "1-9";
  if (count < 50) return "10-49";
  if (count < 250) return "50-249";
  if (count < 1000) return "250-999";
  if (count < 5000) return "1000-4999";
  return "5000+";
}

/**
 * The industry as the page's own markup declares it.
 *
 * schema.org and Open Graph both carry a machine-readable business type that
 * the company chose, which beats a model's guess from prose.
 */
/**
 * schema.org business types that actually name a line of business.
 *
 * This is an allowlist rather than a blocklist on purpose. A page carries many
 * types, most of them structural (WebPage, ContactPoint, Country), and trying
 * to name them all to exclude them is a losing game: the first attempt here
 * emitted "Contact Point" and then "Country" as industries. If nothing in this
 * list appears, no industry is claimed and the model is left to judge it.
 */
const BUSINESS_SCHEMA_TYPES = new Set([
  "accountingservice", "airline", "amusementpark", "animalshelter", "apartmentcomplex", "attorney",
  "autobodyshop", "autodealer", "autopartsstore", "autorental", "autorepair", "bakery", "bank",
  "barorpub", "beautysalon", "bedandbreakfast", "bikestore", "bookstore", "brewery", "cafeorcoffeeshop",
  "campground", "casino", "childcare", "clothingstore", "collegeoruniversity", "computerstore",
  "dayspa", "dentist", "departmentstore", "dryclean", "electrician", "electronicsstore",
  "elementaryschool", "emergencyservice", "employmentagency", "entertainmentbusiness", "eventvenue",
  "exercisegym", "financialservice", "florist", "foodestablishment", "funeralhome", "furniturestore",
  "gardenstore", "generalcontractor", "golfcourse", "groceryorsupermarket", "hairsalon", "hardwarestore",
  "healthandbeautybusiness", "healthclub", "highschool", "hobbyshop", "homeandconstructionbusiness",
  "homegoodsstore", "hospital", "hostel", "hotel", "housepainter", "hvacbusiness", "insuranceagency",
  "internetcafe", "jewelrystore", "legalservice", "library", "liquorstore", "locksmith",
  "lodgingbusiness", "medicalbusiness", "medicalclinic", "medicalorganization", "mensclothingstore",
  "middleschool", "motel", "motorcycledealer", "motorcyclerepair", "movierentalstore", "movietheater",
  "movingcompany", "museum", "musicstore", "nailsalon", "newsmediaorganization", "nightclub",
  "officeequipmentstore", "outletstore", "painter", "pawnshop", "pestcontrol", "pet store", "petstore",
  "pharmacy", "physician", "plumber", "policestation", "preschool", "professionalservice",
  "publicswimmingpool", "radiostation", "realestateagent", "recyclingcenter", "resort", "restaurant",
  "roofingcontractor", "school", "selfstorage", "shoestore", "shoppingcenter", "skiresort",
  "sportinggoodsstore", "sportsclub", "stadiumorarena", "store", "tattooparlor", "taxiservice",
  "televisionstation", "tiresho", "tireshop", "touristattraction", "touristinformationcenter",
  "travelagency", "veterinarycare", "warehouse", "wholesalestore", "winery",
  "educationalorganization", "governmentorganization", "ngo", "sportsorganization",
  "performinggroup", "airport", "automotivebusiness", "childcarecenter", "foodservice",
]);

export function industryFromMarkup(html: string): { industry: string; evidence: string } | null {
  // Several types usually appear on one page, so each is considered in turn
  // and the first that actually names a line of business wins.
  for (const match of html.matchAll(/"@type"\s*:\s*"([A-Za-z]{4,40})"/g)) {
    const raw = match[1];
    if (!BUSINESS_SCHEMA_TYPES.has(raw.toLowerCase())) continue;
    const readable = raw.replace(/([a-z])([A-Z])/g, "$1 $2").trim();
    return { industry: readable, evidence: `schema.org @type ${raw}` };
  }
  const ogType = /<meta[^>]+property=["']og:type["'][^>]+content=["']([^"']{4,40})["']/i.exec(html);
  if (ogType?.[1] && !/^(website|article|profile)$/i.test(ogType[1])) {
    return { industry: ogType[1].replace(/[._-]+/g, " ").trim(), evidence: `og:type ${ogType[1]}` };
  }
  return null;
}

/**
 * The head-office city from a postal address published in the markup.
 *
 * schema.org addressLocality is the company's own statement of where it is,
 * which is stronger than inferring a city from prose.
 */
export function cityFromMarkup(html: string): { city: string; evidence: string } | null {
  const locality = /"addressLocality"\s*:\s*"([^"]{2,60})"/.exec(html);
  if (locality?.[1]) {
    const city = locality[1].replace(/\s+/g, " ").trim();
    if (/[a-z]/i.test(city)) return { city, evidence: "schema.org addressLocality" };
  }
  const metaCity = /<meta[^>]+(?:name|property)=["'](?:business:contact_data:locality|geo\.placename)["'][^>]+content=["']([^"']{2,60})["']/i.exec(html);
  if (metaCity?.[1]) return { city: metaCity[1].trim(), evidence: "address meta tag" };
  return null;
}

/**
 * Everything that can be read without a model.
 *
 * Markup is preferred over prose throughout, because markup is the company
 * speaking in its own structured words rather than a sentence being interpreted.
 */
export function extractFacts(input: { html?: string | null; text?: string | null; description?: string | null }): ExtractedFacts {
  const html = String(input.html || "");
  // Prose is read from the description first: an about blurb states the founding
  // year far more often than a navigation-heavy body dump does.
  const prose = `${input.description || ""}\n${String(input.text || "").slice(0, 40_000)}`;

  const founded = foundedYearFrom(prose);
  const employees = employeesFrom(prose);
  const industry = industryFromMarkup(html);
  const city = cityFromMarkup(html);

  const evidence: Record<string, string> = {};
  if (founded) evidence.founded_year = founded.evidence;
  if (employees) evidence.employee_count = employees.evidence;
  if (industry) evidence.industry = industry.evidence;
  if (city) evidence.city = city.evidence;

  return {
    founded_year: founded?.year ?? null,
    employee_count: employees?.count ?? null,
    employee_range: employees ? bandForCount(employees.count) : null,
    industry: industry?.industry ?? null,
    city: city?.city ?? null,
    evidence,
  };
}

/** A short line naming what was already established, for an AI prompt. */
export function factsForPrompt(facts: ExtractedFacts): string {
  const known: string[] = [];
  if (facts.founded_year) known.push(`founded ${facts.founded_year}`);
  if (facts.employee_count) known.push(`about ${facts.employee_count} staff (${facts.employee_range})`);
  if (facts.industry) known.push(`industry ${facts.industry}`);
  if (facts.city) known.push(`city ${facts.city}`);
  return known.length ? known.join(", ") : "";
}
