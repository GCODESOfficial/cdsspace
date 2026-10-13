/**
 * Who the super admin is. Kept free of server imports so every guard can ask
 * the same question the same way.
 */
export const SUPER_ADMIN_EMAIL = process.env.SUPER_ADMIN_EMAIL || "ceo@cdsspace.pro";
export const SUPER_ADMIN_USERNAME = "superadmin";

/**
 * True for the super admin's own account, by email or by the team-portal
 * username that mirrors it. A session for this identity carries full control
 * of the platform, so it may only come from the admin sign-in with its second
 * step - never from a team session, a legacy provider session, or a bridge.
 */
export function isSuperAdminIdentity(identity: { email?: string | null; username?: string | null }) {
  const email = String(identity.email || "").trim().toLowerCase();
  const username = String(identity.username || "").trim().toLowerCase();
  return (Boolean(email) && email === SUPER_ADMIN_EMAIL.toLowerCase()) || username === SUPER_ADMIN_USERNAME;
}
