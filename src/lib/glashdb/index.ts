import { createClient as createGlashCompatSdkClient } from "@supabase/supabase-js";
import { createGlashBrowserQueryClient } from "@/lib/glashdb/query-browser";
import { getGlashDbBrowserConfig, getGlashDbServiceRoleConfig } from "./env";
import { getGlashRealtimeOptions } from "./realtime-transport";
import { guardStorage } from "./storage-guard";

function createGlashCompatClient(serviceRole = false) {
  try {
    const config = serviceRole ? getGlashDbServiceRoleConfig() : getGlashDbBrowserConfig();
    const key = serviceRole ? getGlashDbServiceRoleConfig().serviceRoleKey : config.anonKey;
    return createGlashCompatSdkClient(config.url, key, {
      auth: {
        persistSession: !serviceRole,
        autoRefreshToken: !serviceRole,
        storageKey: serviceRole ? "glashdb-service-compat" : "glashdb-browser-compat",
      },
      realtime: getGlashRealtimeOptions(),
    });
  } catch {
    return null;
  }
}

const compatBrowser = createGlashCompatClient(false);
const compatAdmin = createGlashCompatClient(true);

type CompatClient = NonNullable<ReturnType<typeof createGlashCompatClient>>;

/**
 * The compat client is null when GlashDB is not configured for this runtime.
 * Callers reach for `.storage` and `.auth` directly, so handing them undefined
 * turns a missing configuration into "cannot read properties of undefined" at
 * the moment of an upload. These stand-ins fail with a sentence that says what
 * is actually wrong instead.
 */
function unconfigured(part: string): never {
  throw new Error(`GlashDB ${part} is not configured in this environment.`);
}

/**
 * Storage, with the object-key gate around it.
 *
 * Wrapping here rather than at each call site is the point: there is no second
 * way to reach a bucket, so a route written later cannot forget the check.
 */
const storageOf = (client: CompatClient | null): CompatClient["storage"] =>
  client?.storage
    ? guardStorage(client.storage as never)
    : (new Proxy({}, { get: () => () => unconfigured("storage") }) as CompatClient["storage"]);

const authOf = (client: CompatClient | null): CompatClient["auth"] =>
  client?.auth ?? (new Proxy({}, { get: () => () => unconfigured("auth") }) as CompatClient["auth"]);

export const glashdb = createGlashBrowserQueryClient({
  auth: authOf(compatBrowser),
  storage: storageOf(compatBrowser),
  channel: compatBrowser?.channel.bind(compatBrowser),
  removeChannel: compatBrowser?.removeChannel.bind(compatBrowser),
  getChannels: compatBrowser?.getChannels.bind(compatBrowser),
});

export const glashdbAdmin = createGlashBrowserQueryClient({
  auth: authOf(compatAdmin),
  storage: storageOf(compatAdmin),
  channel: compatAdmin?.channel.bind(compatAdmin),
  removeChannel: compatAdmin?.removeChannel.bind(compatAdmin),
  getChannels: compatAdmin?.getChannels.bind(compatAdmin),
});

export function getGlashDbAdmin() {
  return glashdbAdmin;
}

// Backward-compatible export names. Database methods on these objects use
// Glash Postgres through DATABASE_URL/DIRECT_URL, while auth/storage/realtime
// use the GlashDB endpoint configured in env.ts.
export const supabase = glashdb;
export const supabaseAdmin = glashdbAdmin;
export const getSupabaseAdmin = getGlashDbAdmin;
