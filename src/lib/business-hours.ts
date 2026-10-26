/**
 * Whether a company is at work right now, worked out from where it operates.
 *
 * An email that lands at 1am is read last, under a pile of overnight mail,
 * and sometimes answered by an "we are closed" autoresponder. Before a
 * proposal or outreach email goes out, the sender is shown the company's local
 * time and whether it is inside a normal working day there.
 *
 * Where a company is comes from what research holds, in order of how precise
 * it is: the city, the country, the dialling code of a phone number, and the
 * web domain's country ending. A city pins one time zone. A country that spans
 * several (the United States, Canada, Australia) without a city is checked in
 * all of them, and only counts as open when it is open in every one.
 *
 * No server imports: the send windows run this in the browser so the clock
 * keeps moving while the window is open.
 */

export type CompanyClock = {
  /** IANA zones. One when the place is known; several when only a wide country is. */
  zones: string[];
  /** What the sender reads, such as "Irving, United States" or "United States". */
  place: string;
  /** Working days, 0 = Sunday. */
  workdays: number[];
  /** Working hours in local time, 24-hour. */
  opens: number;
  closes: number;
  /** How the place was found. */
  source: "city" | "country" | "phone" | "domain";
};

export type ClockStatus = {
  state: "open" | "closing_soon" | "closed" | "day_off" | "partly_open";
  /** Local time in each zone, for display. */
  local: Array<{ zone: string; time: string; weekday: string; label: string }>;
  /** The next moment every zone is inside working hours, if not now. */
  nextOpen: Date | null;
};

// Country: ISO code, name, zones (first is the main one), working days when not
// Monday to Friday. Covers every country in the prospect directory and the
// usual markets beyond it.
type CountryRow = [iso: string, name: string, zones: string[], workdays?: number[]];

const SUN_THU = [0, 1, 2, 3, 4];
const MON_FRI = [1, 2, 3, 4, 5];
const SAT_THU = [6, 0, 1, 2, 3, 4];
const SUN_FRI = [0, 1, 2, 3, 4, 5];

const COUNTRIES: CountryRow[] = [
  ["US", "United States", ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"]],
  ["CA", "Canada", ["America/Toronto", "America/Winnipeg", "America/Edmonton", "America/Vancouver"]],
  ["AU", "Australia", ["Australia/Sydney", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth"]],
  ["MX", "Mexico", ["America/Mexico_City"]],
  ["BR", "Brazil", ["America/Sao_Paulo"]],
  ["RU", "Russia", ["Europe/Moscow"]],
  ["ID", "Indonesia", ["Asia/Jakarta"]],
  ["KZ", "Kazakhstan", ["Asia/Almaty"]],
  ["GB", "United Kingdom", ["Europe/London"]],
  ["IE", "Ireland", ["Europe/Dublin"]],
  ["NG", "Nigeria", ["Africa/Lagos"]],
  ["GH", "Ghana", ["Africa/Accra"]],
  ["KE", "Kenya", ["Africa/Nairobi"]],
  ["RW", "Rwanda", ["Africa/Kigali"]],
  ["UG", "Uganda", ["Africa/Kampala"]],
  ["TZ", "Tanzania", ["Africa/Dar_es_Salaam"]],
  ["ET", "Ethiopia", ["Africa/Addis_Ababa"]],
  ["ZA", "South Africa", ["Africa/Johannesburg"]],
  ["EG", "Egypt", ["Africa/Cairo"], SUN_THU],
  ["MA", "Morocco", ["Africa/Casablanca"]],
  ["TN", "Tunisia", ["Africa/Tunis"]],
  ["DZ", "Algeria", ["Africa/Algiers"], SUN_THU],
  ["LY", "Libya", ["Africa/Tripoli"], SUN_THU],
  ["SD", "Sudan", ["Africa/Khartoum"], SUN_THU],
  ["SN", "Senegal", ["Africa/Dakar"]],
  ["CI", "Ivory Coast", ["Africa/Abidjan"]],
  ["CM", "Cameroon", ["Africa/Douala"]],
  ["ZM", "Zambia", ["Africa/Lusaka"]],
  ["ZW", "Zimbabwe", ["Africa/Harare"]],
  ["BW", "Botswana", ["Africa/Gaborone"]],
  ["NA", "Namibia", ["Africa/Windhoek"]],
  ["MU", "Mauritius", ["Indian/Mauritius"]],
  ["AE", "United Arab Emirates", ["Asia/Dubai"]],
  ["SA", "Saudi Arabia", ["Asia/Riyadh"], SUN_THU],
  ["QA", "Qatar", ["Asia/Qatar"], SUN_THU],
  ["KW", "Kuwait", ["Asia/Kuwait"], SUN_THU],
  ["BH", "Bahrain", ["Asia/Bahrain"], SUN_THU],
  ["OM", "Oman", ["Asia/Muscat"], SUN_THU],
  ["JO", "Jordan", ["Asia/Amman"], SUN_THU],
  ["IQ", "Iraq", ["Asia/Baghdad"], SUN_THU],
  ["SY", "Syria", ["Asia/Damascus"], SUN_THU],
  ["LB", "Lebanon", ["Asia/Beirut"]],
  ["IL", "Israel", ["Asia/Jerusalem"], SUN_THU],
  ["PS", "Palestine", ["Asia/Hebron"], SAT_THU],
  ["YE", "Yemen", ["Asia/Aden"], SUN_THU],
  ["IR", "Iran", ["Asia/Tehran"], [6, 0, 1, 2, 3]],
  ["TR", "Turkey", ["Europe/Istanbul"]],
  ["IN", "India", ["Asia/Kolkata"]],
  ["PK", "Pakistan", ["Asia/Karachi"]],
  ["BD", "Bangladesh", ["Asia/Dhaka"], SUN_THU],
  ["LK", "Sri Lanka", ["Asia/Colombo"]],
  ["NP", "Nepal", ["Asia/Kathmandu"], SUN_FRI],
  ["SG", "Singapore", ["Asia/Singapore"]],
  ["MY", "Malaysia", ["Asia/Kuala_Lumpur"]],
  ["TH", "Thailand", ["Asia/Bangkok"]],
  ["VN", "Vietnam", ["Asia/Ho_Chi_Minh"]],
  ["PH", "Philippines", ["Asia/Manila"]],
  ["CN", "China", ["Asia/Shanghai"]],
  ["HK", "Hong Kong", ["Asia/Hong_Kong"]],
  ["TW", "Taiwan", ["Asia/Taipei"]],
  ["JP", "Japan", ["Asia/Tokyo"]],
  ["KR", "South Korea", ["Asia/Seoul"]],
  ["NZ", "New Zealand", ["Pacific/Auckland"]],
  ["FR", "France", ["Europe/Paris"]],
  ["DE", "Germany", ["Europe/Berlin"]],
  ["NL", "Netherlands", ["Europe/Amsterdam"]],
  ["BE", "Belgium", ["Europe/Brussels"]],
  ["LU", "Luxembourg", ["Europe/Luxembourg"]],
  ["CH", "Switzerland", ["Europe/Zurich"]],
  ["AT", "Austria", ["Europe/Vienna"]],
  ["ES", "Spain", ["Europe/Madrid"]],
  ["PT", "Portugal", ["Europe/Lisbon"]],
  ["IT", "Italy", ["Europe/Rome"]],
  ["GR", "Greece", ["Europe/Athens"]],
  ["CY", "Cyprus", ["Asia/Nicosia"]],
  ["MT", "Malta", ["Europe/Malta"]],
  ["DK", "Denmark", ["Europe/Copenhagen"]],
  ["SE", "Sweden", ["Europe/Stockholm"]],
  ["NO", "Norway", ["Europe/Oslo"]],
  ["FI", "Finland", ["Europe/Helsinki"]],
  ["IS", "Iceland", ["Atlantic/Reykjavik"]],
  ["EE", "Estonia", ["Europe/Tallinn"]],
  ["LV", "Latvia", ["Europe/Riga"]],
  ["LT", "Lithuania", ["Europe/Vilnius"]],
  ["PL", "Poland", ["Europe/Warsaw"]],
  ["CZ", "Czech Republic", ["Europe/Prague"]],
  ["SK", "Slovakia", ["Europe/Bratislava"]],
  ["HU", "Hungary", ["Europe/Budapest"]],
  ["RO", "Romania", ["Europe/Bucharest"]],
  ["BG", "Bulgaria", ["Europe/Sofia"]],
  ["RS", "Serbia", ["Europe/Belgrade"]],
  ["HR", "Croatia", ["Europe/Zagreb"]],
  ["SI", "Slovenia", ["Europe/Ljubljana"]],
  ["UA", "Ukraine", ["Europe/Kyiv"]],
  ["GE", "Georgia", ["Asia/Tbilisi"]],
  ["AM", "Armenia", ["Asia/Yerevan"]],
  ["AZ", "Azerbaijan", ["Asia/Baku"]],
  ["AR", "Argentina", ["America/Argentina/Buenos_Aires"]],
  ["CL", "Chile", ["America/Santiago"]],
  ["CO", "Colombia", ["America/Bogota"]],
  ["PE", "Peru", ["America/Lima"]],
  ["EC", "Ecuador", ["America/Guayaquil"]],
  ["VE", "Venezuela", ["America/Caracas"]],
  ["UY", "Uruguay", ["America/Montevideo"]],
  ["PY", "Paraguay", ["America/Asuncion"]],
  ["BO", "Bolivia", ["America/La_Paz"]],
  ["CR", "Costa Rica", ["America/Costa_Rica"]],
  ["PA", "Panama", ["America/Panama"]],
  ["GT", "Guatemala", ["America/Guatemala"]],
  ["DO", "Dominican Republic", ["America/Santo_Domingo"]],
  ["JM", "Jamaica", ["America/Jamaica"]],
  ["PR", "Puerto Rico", ["America/Puerto_Rico"]],
];

const ALIASES: Record<string, string> = {
  usa: "US", "united states of america": "US", america: "US", "u.s.": "US", "u.s.a.": "US",
  uk: "GB", "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB",
  uae: "AE", emirates: "AE", "kingdom of saudi arabia": "SA", ksa: "SA",
  "korea": "KR", "republic of korea": "KR", "czechia": "CZ", "côte d'ivoire": "CI", "cote d'ivoire": "CI",
  "türkiye": "TR", "turkiye": "TR", "russian federation": "RU", "viet nam": "VN", "holland": "NL",
  "state of palestine": "PS", "palestinian territories": "PS",
};

// Cities that settle which zone a wide country means. Lowercase, without the
// state, the way research stores them.
const CITY_ZONES: Record<string, Array<{ iso: string; zone: string }>> = {};
const addCities = (iso: string, zone: string, cities: string) => {
  for (const city of cities.split("|")) (CITY_ZONES[city] ||= []).push({ iso, zone });
};
addCities("US", "America/New_York", "new york|brooklyn|manhattan|boston|cambridge|philadelphia|pittsburgh|washington|baltimore|atlanta|miami|orlando|tampa|jacksonville|charlotte|raleigh|durham|richmond|norfolk|virginia beach|columbus|cleveland|cincinnati|detroit|ann arbor|indianapolis|louisville|buffalo|rochester|albany|hartford|providence|newark|jersey city|princeton|stamford|wilmington|charleston|savannah|fort lauderdale|west palm beach|boca raton|knoxville|lexington|grand rapids|arlington|mclean|reston|alexandria|herndon|bethesda|rockville|toledo|akron|syracuse|portland, me");
addCities("US", "America/Chicago", "chicago|houston|dallas|austin|san antonio|fort worth|irving|plano|frisco|arlington, tx|el paso|minneapolis|st. paul|saint paul|milwaukee|madison|kansas city|st. louis|saint louis|omaha|lincoln|des moines|oklahoma city|tulsa|new orleans|baton rouge|memphis|nashville|birmingham|little rock|jackson|wichita|sioux falls|fargo|green bay|naperville|evanston|schaumburg|the woodlands|sugar land|round rock|mobile|huntsville|lubbock|corpus christi");
addCities("US", "America/Denver", "denver|boulder|colorado springs|salt lake city|provo|albuquerque|santa fe|cheyenne|boise|billings|aurora|lakewood|fort collins|golden|lehi|ogden|el paso, nm");
addCities("US", "America/Phoenix", "phoenix|scottsdale|tempe|mesa|chandler|tucson|gilbert|glendale, az");
addCities("US", "America/Los_Angeles", "los angeles|san francisco|san jose|san diego|oakland|sacramento|palo alto|mountain view|menlo park|sunnyvale|santa clara|cupertino|redwood city|irvine|santa monica|pasadena|long beach|fresno|seattle|bellevue|redmond|tacoma|spokane|portland|beaverton|eugene|las vegas|henderson|reno|burbank|anaheim|santa barbara|berkeley|san mateo|south san francisco|kirkland|vancouver, wa");
addCities("US", "America/Anchorage", "anchorage|juneau|fairbanks");
addCities("US", "Pacific/Honolulu", "honolulu");
addCities("CA", "America/Toronto", "toronto|ottawa|montreal|montréal|quebec|québec|mississauga|hamilton|kitchener|waterloo|london, on|markham|brampton|laval|gatineau");
addCities("CA", "America/Halifax", "halifax|moncton|fredericton|charlottetown");
addCities("CA", "America/St_Johns", "st. john's|st johns");
addCities("CA", "America/Winnipeg", "winnipeg");
addCities("CA", "America/Regina", "regina|saskatoon");
addCities("CA", "America/Edmonton", "calgary|edmonton|red deer");
addCities("CA", "America/Vancouver", "vancouver|victoria|surrey|burnaby|richmond, bc|kelowna");
addCities("AU", "Australia/Sydney", "sydney|canberra|newcastle|wollongong|melbourne|hobart|geelong");
addCities("AU", "Australia/Brisbane", "brisbane|gold coast|sunshine coast|cairns|townsville");
addCities("AU", "Australia/Adelaide", "adelaide");
addCities("AU", "Australia/Darwin", "darwin");
addCities("AU", "Australia/Perth", "perth|fremantle");
addCities("BR", "America/Manaus", "manaus");
addCities("MX", "America/Tijuana", "tijuana|mexicali|ensenada");
addCities("MX", "America/Cancun", "cancun|cancún");
addCities("MX", "America/Monterrey", "monterrey");
addCities("ID", "Asia/Makassar", "makassar|bali|denpasar");
addCities("ID", "Asia/Jayapura", "jayapura");
addCities("RU", "Asia/Yekaterinburg", "yekaterinburg");
addCities("RU", "Asia/Novosibirsk", "novosibirsk");
addCities("RU", "Asia/Vladivostok", "vladivostok");

// International dialling codes, longest first when matched.
const DIAL: Record<string, string> = {
  "1": "US", "7": "RU", "20": "EG", "27": "ZA", "30": "GR", "31": "NL", "32": "BE", "33": "FR", "34": "ES", "36": "HU", "39": "IT",
  "40": "RO", "41": "CH", "43": "AT", "44": "GB", "45": "DK", "46": "SE", "47": "NO", "48": "PL", "49": "DE",
  "51": "PE", "52": "MX", "54": "AR", "55": "BR", "56": "CL", "57": "CO", "58": "VE", "60": "MY", "61": "AU", "62": "ID", "63": "PH",
  "64": "NZ", "65": "SG", "66": "TH", "81": "JP", "82": "KR", "84": "VN", "86": "CN", "90": "TR", "91": "IN", "92": "PK", "94": "LK",
  "98": "IR", "212": "MA", "213": "DZ", "216": "TN", "218": "LY", "221": "SN", "225": "CI", "233": "GH", "234": "NG", "237": "CM",
  "249": "SD", "250": "RW", "251": "ET", "254": "KE", "255": "TZ", "256": "UG", "260": "ZM", "263": "ZW", "264": "NA", "267": "BW",
  "230": "MU", "351": "PT", "352": "LU", "353": "IE", "354": "IS", "356": "MT", "357": "CY", "358": "FI", "359": "BG", "370": "LT",
  "371": "LV", "372": "EE", "374": "AM", "380": "UA", "381": "RS", "385": "HR", "386": "SI", "420": "CZ", "421": "SK",
  "852": "HK", "880": "BD", "886": "TW", "961": "LB", "962": "JO", "963": "SY", "964": "IQ", "965": "KW", "966": "SA", "967": "YE",
  "968": "OM", "970": "PS", "971": "AE", "972": "IL", "973": "BH", "974": "QA", "977": "NP", "994": "AZ", "995": "GE",
};

const BY_ISO = new Map(COUNTRIES.map((row) => [row[0], row]));
const BY_NAME = new Map(COUNTRIES.map((row) => [row[1].toLowerCase(), row]));

function countryRow(value: string | null | undefined): CountryRow | null {
  const clean = String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return null;
  if (BY_NAME.has(clean)) return BY_NAME.get(clean)!;
  if (ALIASES[clean]) return BY_ISO.get(ALIASES[clean]) || null;
  if (clean.length === 2 && BY_ISO.has(clean.toUpperCase())) return BY_ISO.get(clean.toUpperCase())!;
  return null;
}

/** The country named anywhere in a free-text location such as "Irving, United States". */
function countryInText(text: string): CountryRow | null {
  const parts = text.split(/[,/|]+/).map((part) => part.trim()).filter(Boolean);
  for (const part of parts.reverse()) {
    const row = countryRow(part);
    if (row) return row;
  }
  return null;
}

function countryFromPhone(phones: string[]): CountryRow | null {
  for (const phone of phones) {
    const raw = String(phone || "").trim();
    if (!raw.startsWith("+") && !raw.startsWith("00")) continue;
    const digits = raw.replace(/^00/, "").replace(/\D/g, "");
    for (const length of [3, 2, 1]) {
      const iso = DIAL[digits.slice(0, length)];
      if (iso && BY_ISO.has(iso)) return BY_ISO.get(iso)!;
    }
  }
  return null;
}

function countryFromDomain(domain: string | null | undefined): CountryRow | null {
  const host = String(domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").split(/[/:?#]/)[0];
  const tld = host.split(".").pop() || "";
  if (tld.length !== 2) return null;
  return BY_ISO.get(tld === "uk" ? "GB" : tld.toUpperCase()) || null;
}

function cityZone(city: string | null | undefined, row: CountryRow | null): { zone: string; row: CountryRow } | null {
  const clean = String(city || "").trim().toLowerCase();
  const matches = clean ? CITY_ZONES[clean] || [] : [];
  // A city name shared across countries (Vancouver, Cambridge, Richmond) only
  // counts for the country already known; with no country, the first wins.
  const match = row ? matches.find((entry) => entry.iso === row[0]) : matches[0];
  return match ? { zone: match.zone, row: row || BY_ISO.get(match.iso)! } : null;
}

/**
 * Works out where a company operates and its working week. Returns null when
 * nothing places it, which the caller shows as "local time unknown".
 */
export function resolveCompanyClock(hints: {
  city?: string | null;
  country?: string | null;
  location?: string | null;
  phones?: Array<string | null | undefined>;
  domain?: string | null;
}): CompanyClock | null {
  const location = String(hints.location || "").trim();
  let row = countryRow(hints.country) || (location ? countryInText(location) : null);
  let source: CompanyClock["source"] = "country";
  if (!row) {
    row = countryFromPhone((hints.phones || []).filter(Boolean) as string[]);
    source = "phone";
  }
  if (!row) {
    row = countryFromDomain(hints.domain);
    source = "domain";
  }

  const city = String(hints.city || "").trim() || (location.includes(",") ? location.split(",")[0].trim() : "");
  const pinned = cityZone(city, row);
  if (pinned) row = pinned.row;
  if (!row) return null;

  const zones = pinned ? [pinned.zone] : row[2];
  const country = row[1];
  // The city is worth naming whenever it is the city the zone belongs to:
  // always for a single-zone country, and for a wide one only when it pinned it.
  const place = city && (pinned || row[2].length === 1) ? `${city}, ${country}` : country;
  return {
    zones,
    place,
    workdays: row[3] || MON_FRI,
    opens: 9,
    closes: 17,
    source: pinned ? "city" : source,
  };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsIn(zone: string, at: Date) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit", hourCycle: "h23" });
    formatters.set(zone, formatter);
  }
  const parts = formatter.formatToParts(at);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(value("weekday"));
  return { weekday, hour: Number(value("hour")) % 24, minute: Number(value("minute")) };
}

function openIn(clock: CompanyClock, zone: string, at: Date) {
  const { weekday, hour, minute } = partsIn(zone, at);
  const minutes = hour * 60 + minute;
  return clock.workdays.includes(weekday) && minutes >= clock.opens * 60 && minutes < clock.closes * 60;
}

const ZONE_LABEL: Record<string, string> = {
  "America/New_York": "Eastern", "America/Chicago": "Central", "America/Denver": "Mountain", "America/Phoenix": "Arizona",
  "America/Los_Angeles": "Pacific", "America/Toronto": "Eastern", "America/Winnipeg": "Central", "America/Edmonton": "Mountain",
  "America/Vancouver": "Pacific", "Australia/Sydney": "Sydney", "Australia/Brisbane": "Brisbane", "Australia/Adelaide": "Adelaide",
  "Australia/Perth": "Perth",
};

/** Where a company's working day stands at a moment, and when it next opens. */
export function clockStatus(clock: CompanyClock, now: Date = new Date()): ClockStatus {
  const local = clock.zones.map((zone) => {
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true }).format(now).replace(/\s?([ap])m/i, (_, letter) => ` ${letter.toLowerCase()}m`);
    const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long" }).format(now);
    const label = ZONE_LABEL[zone] || zone.split("/").pop()!.replace(/_/g, " ");
    return { zone, time, weekday, label };
  });

  const openZones = clock.zones.filter((zone) => openIn(clock, zone, now));
  const allOpen = openZones.length === clock.zones.length;
  let state: ClockStatus["state"];
  if (allOpen) {
    const soon = new Date(now.getTime() + 60 * 60_000);
    state = clock.zones.every((zone) => openIn(clock, zone, soon)) ? "open" : "closing_soon";
  } else if (openZones.length) {
    state = "partly_open";
  } else {
    const main = partsIn(clock.zones[0], now);
    state = clock.workdays.includes(main.weekday) ? "closed" : "day_off";
  }

  let nextOpen: Date | null = null;
  if (!allOpen) {
    // Fifteen-minute steps over the next eight days find the first moment the
    // whole of the company's area is at work.
    const start = new Date(Math.ceil(now.getTime() / (15 * 60_000)) * 15 * 60_000);
    for (let step = 0; step < 8 * 24 * 4; step += 1) {
      const at = new Date(start.getTime() + step * 15 * 60_000);
      if (clock.zones.every((zone) => openIn(clock, zone, at))) { nextOpen = at; break; }
    }
  }
  return { state, local, nextOpen };
}

/** "8 h 10 min", "45 min", "2 days". */
export function waitLabel(from: Date, to: Date) {
  const minutes = Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));
  if (minutes >= 48 * 60) return `${Math.round(minutes / (24 * 60))} days`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours} h${rest ? ` ${rest} min` : ""}` : `${rest} min`;
}
