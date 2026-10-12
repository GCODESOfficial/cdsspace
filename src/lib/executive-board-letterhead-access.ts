import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";
import { createActorHasAdminPermission, type CreateActor } from "@/lib/create-platform/session";

/**
 * Who may reach the Executive Board letterhead page, and who may see a document.
 *
 * An admin is identified by the same value the rest of CREATE uses as the
 * owner: the team member id when there is one, otherwise the email address.
 * Both are matched on lookup, so a sub-admin invited by email before they had a
 * member id keeps their access afterwards.
 */

export type LetterheadAdmin = {
  memberKey: string;
  email: string;
  name: string;
  roleTitle: string | null;
};

/** Every sub-admin who could be granted access, from both admin sources. */
export async function listGrantableAdmins(): Promise<LetterheadAdmin[]> {
  const members = await glashQuery<{ id: string; email: string; full_name: string | null; role_title: string | null }>(
    `select id::text, email, full_name, role_title
       from public.team_members
      where is_sub_admin = true and is_active = true and email is not null
      order by full_name nulls last, email`,
  ).catch(() => []);

  // Older sub-admins predate team_members and live in their own table.
  const legacy = await glashQuery<{ email: string; name: string | null }>(
    `select email, name from public.sub_admins where is_active = true and email is not null order by name nulls last, email`,
  ).catch(() => []);

  const byEmail = new Map<string, LetterheadAdmin>();
  for (const member of members) {
    byEmail.set(member.email.toLowerCase(), {
      memberKey: member.id,
      email: member.email,
      name: member.full_name || member.email,
      roleTitle: member.role_title,
    });
  }
  for (const entry of legacy) {
    const key = entry.email.toLowerCase();
    if (byEmail.has(key)) continue;
    byEmail.set(key, { memberKey: entry.email, email: entry.email, name: entry.name || entry.email, roleTitle: null });
  }
  return Array.from(byEmail.values());
}

export async function listPageAccess(): Promise<LetterheadAdmin[]> {
  const rows = await glashQuery<{ member_key: string; email: string; name: string | null }>(
    `select member_key, email, name from public.executive_board_letterhead_access order by name nulls last, email`,
  ).catch(() => []);
  return rows.map((row) => ({ memberKey: row.member_key, email: row.email, name: row.name || row.email, roleTitle: null }));
}

/** Replaces the access list with exactly the admins chosen on the page. */
export async function savePageAccess(memberKeys: string[], grantedBy: string) {
  const wanted = Array.from(new Set(memberKeys.map((key) => String(key || "").trim()).filter(Boolean)));
  const candidates = await listGrantableAdmins();
  const chosen = candidates.filter((candidate) => wanted.includes(candidate.memberKey));

  await glashQuery(
    `delete from public.executive_board_letterhead_access where member_key <> all($1::text[])`,
    [chosen.map((entry) => entry.memberKey)],
  );
  for (const entry of chosen) {
    await glashQuery(
      `insert into public.executive_board_letterhead_access (member_key, email, name, granted_by)
       values ($1,$2,$3,$4)
       on conflict (member_key) do update set email = excluded.email, name = excluded.name`,
      [entry.memberKey, entry.email, entry.name, grantedBy],
    );
  }
  return chosen;
}

/**
 * True when this admin may open the page. The super admin always may; a
 * sub-admin may when they hold the permission or were picked on the page.
 */
export async function canOpenLetterheadPage(input: { isSuperAdmin: boolean; hasPermission: boolean; memberKey: string; email: string }) {
  if (input.isSuperAdmin || input.hasPermission) return true;
  const rows = await glashQuery<{ member_key: string }>(
    `select member_key from public.executive_board_letterhead_access
      where member_key = $1 or lower(email) = lower($2) limit 1`,
    [input.memberKey, input.email],
  ).catch(() => []);
  return rows.length > 0;
}

/** The admins a single document has been shared with. */
export async function listDocumentShares(letterheadId: string): Promise<LetterheadAdmin[]> {
  const rows = await glashQuery<{ subject_key: string; subject_email: string }>(
    `select subject_key, subject_email from public.create_letterhead_shares
      where letterhead_id = $1::uuid order by subject_email`,
    [letterheadId],
  ).catch(() => []);
  const candidates = await listGrantableAdmins();
  return rows.map((row) => {
    const match = candidates.find((candidate) => candidate.memberKey === row.subject_key);
    return match || { memberKey: row.subject_key, email: row.subject_email, name: row.subject_email, roleTitle: null };
  });
}

/** Replaces the share list for one document. */
export async function saveDocumentShares(letterheadId: string, memberKeys: string[], grantedBy: string) {
  const wanted = Array.from(new Set(memberKeys.map((key) => String(key || "").trim()).filter(Boolean)));
  const candidates = await listGrantableAdmins();
  const chosen = candidates.filter((candidate) => wanted.includes(candidate.memberKey));

  await glashQuery(
    `delete from public.create_letterhead_shares where letterhead_id = $1::uuid and subject_key <> all($2::text[])`,
    [letterheadId, chosen.map((entry) => entry.memberKey)],
  );
  for (const entry of chosen) {
    await glashQuery(
      `insert into public.create_letterhead_shares (letterhead_id, subject_key, subject_email, granted_by)
       values ($1::uuid,$2,$3,$4)
       on conflict (letterhead_id, subject_key) do update set subject_email = excluded.subject_email`,
      [letterheadId, entry.memberKey, entry.email, grantedBy],
    );
  }
  return chosen;
}

/**
 * Whether a CREATE actor may view or work on documents in a letterhead scope.
 * Personal CREATE letterheads are open to their owner. Executive Board
 * documents need the matching permission, or for the admin to have been
 * picked on the letterhead page: that grant lets them write and save their
 * own letters, so every document route checks it the same way, not just the
 * page that lists and creates them.
 */
export async function canUseLetterheadScope(actor: CreateActor, scope: string, access: "view" | "manage") {
  if (scope !== "executive_board") return true;
  if (actor.kind !== "admin") return false;
  if (createActorHasAdminPermission(actor, access === "manage" ? "executive_board.letterhead_manage" : "executive_board.letterhead_view")) return true;
  return canOpenLetterheadPage({ isSuperAdmin: false, hasPermission: false, memberKey: actor.id, email: actor.email });
}
