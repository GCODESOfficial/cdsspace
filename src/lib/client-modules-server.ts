import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import {
    allClientModulesEnabled,
    isClientModuleKey,
    resolveClientModuleVisibility,
    type ClientModuleKey,
    type ClientModuleVisibility,
} from "@/lib/client-modules";

type ModuleFlags = Partial<Record<ClientModuleKey, boolean>>;

function toFlags(rows: unknown): ModuleFlags {
    if (!Array.isArray(rows)) return {};
    return rows.reduce<ModuleFlags>((flags, row) => {
        const record = row as { module_key?: unknown; enabled?: unknown };
        if (isClientModuleKey(record.module_key)) {
            flags[record.module_key] = record.enabled !== false;
        }
        return flags;
    }, {});
}

/** Platform-wide defaults. Modules with no row are on. */
export async function readClientModuleDefaults(): Promise<ModuleFlags> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = getSupabaseAdmin() as any;
    const { data, error } = await db.from("client_dashboard_modules").select("module_key, enabled");
    if (error) throw error;
    return toFlags(data);
}

/** One client's overrides, keyed by module. */
export async function readClientModuleOverrides(userId: string): Promise<ModuleFlags> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = getSupabaseAdmin() as any;
    const { data, error } = await db
        .from("client_dashboard_module_overrides")
        .select("module_key, enabled")
        .eq("user_id", userId);
    if (error) throw error;
    return toFlags(data);
}

/**
 * What this client is allowed to see. A read failure must not lock a client out
 * of their own dashboard, so the fallback is the dashboard we shipped: all on.
 */
/**
 * Whether this account has anything to manage on the Developer page.
 *
 * The menu is earned rather than granted: it appears once someone has asked
 * for an API key, and stays while they hold one. Matched on the account id and
 * on the email as well, because an application is usually made before the
 * account exists and is only linked to it afterwards.
 */
async function hasDeveloperAccess(userId: string): Promise<boolean> {
    try {
        const row = await glashMaybeOne<{ present: number }>(
            `select 1 as present
               from public.developer_api_applications a
               left join public.profiles p on p.id = $1::uuid
              where a.client_user_id = $1::uuid
                 or (p.email is not null and lower(a.email) = lower(p.email))
              limit 1`,
            [userId],
        );
        return Boolean(row);
    } catch (error) {
        // A lookup failure must not hand out a menu nobody asked for.
        console.error("[client-modules] developer access lookup failed", error);
        return false;
    }
}

export async function getClientModuleVisibility(userId: string): Promise<ClientModuleVisibility> {
    try {
        const [defaults, overrides, developer] = await Promise.all([
            readClientModuleDefaults(),
            readClientModuleOverrides(userId),
            hasDeveloperAccess(userId),
        ]);
        const resolved = resolveClientModuleVisibility(defaults, overrides);
        // Data decides this one, not the admin module switches: a client who
        // never applied has no key to manage and no reason to see the page.
        return { ...resolved, developer: resolved.developer !== false && developer };
    } catch (error) {
        console.error("[client-modules] visibility lookup failed", error);
        return { ...allClientModulesEnabled(), developer: false };
    }
}
