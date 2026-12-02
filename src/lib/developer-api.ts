/**
 * The tools a developer can ask for, and what each plan allows.
 *
 * Shared by the public application form, the admin review screen and the API
 * itself so the three cannot drift: a product offered on the form is one the
 * reviewer can grant and the gateway recognises, and a tier shown to an
 * applicant is the rate they actually get.
 *
 * No server imports, so the marketing page can read the same list.
 */

export const DEVELOPER_PRODUCTS = [
  {
    key: "cmeet",
    name: "cMeet",
    tagline: "Voice and video calls, ringing, host controls and live translation.",
    scopes: ["meetings:create", "meetings:read"],
  },
  {
    key: "chat",
    name: "Chat",
    tagline: "Conversations, attachments and delivery state between your users and your team.",
    scopes: ["chat:read", "chat:write"],
  },
  {
    key: "create",
    name: "Create Studio",
    tagline: "Letterheads, barcodes and branded artwork generated from your own data.",
    scopes: ["create:render", "create:read"],
  },
] as const;

export type DeveloperProduct = (typeof DEVELOPER_PRODUCTS)[number]["key"];

const PRODUCT_KEYS = new Set<string>(DEVELOPER_PRODUCTS.map((product) => product.key));

export function isDeveloperProduct(value: unknown): value is DeveloperProduct {
  return typeof value === "string" && PRODUCT_KEYS.has(value);
}

export function productName(key: string) {
  return DEVELOPER_PRODUCTS.find((product) => product.key === key)?.name || key;
}

/**
 * Plans. Free is enough to build and demonstrate against; pro is the rate a
 * product in front of real users needs.
 */
export const DEVELOPER_TIERS = [
  {
    key: "free",
    name: "Free",
    rateLimitPerMinute: 60,
    blurb: "60 requests a minute. For building, testing and small internal tools.",
  },
  {
    key: "pro",
    name: "Pro",
    rateLimitPerMinute: 600,
    blurb: "600 requests a minute. For a product serving real users.",
  },
] as const;

export type DeveloperTier = (typeof DEVELOPER_TIERS)[number]["key"];

export function isDeveloperTier(value: unknown): value is DeveloperTier {
  return value === "free" || value === "pro";
}

export function tierRateLimit(tier: string) {
  return DEVELOPER_TIERS.find((entry) => entry.key === tier)?.rateLimitPerMinute
    ?? DEVELOPER_TIERS[0].rateLimitPerMinute;
}

/** The scopes a key gets from the products it was granted. */
export function scopesForProducts(products: readonly string[]) {
  const scopes = new Set<string>();
  for (const product of DEVELOPER_PRODUCTS) {
    if (products.includes(product.key)) for (const scope of product.scopes) scopes.add(scope);
  }
  return Array.from(scopes);
}

/**
 * Keys are prefixed so a leaked string is recognisable as ours in a log or a
 * repository, and so the gateway can reject anything else without a database
 * lookup.
 */
export const DEVELOPER_KEY_PREFIX = "cds_live_";
