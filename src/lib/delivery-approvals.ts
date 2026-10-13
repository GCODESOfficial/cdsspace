import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

/**
 * Who has signed off a delivery, and whether that is enough to send it.
 *
 * The rule is a quality gate, not a formality: finished work reaches a client
 * only after two different admins have looked at it, or one super admin has.
 * The person who submitted the work is never one of them.
 *
 * Approvals are recorded against the version that was reviewed. A delivery
 * re-opened for changes therefore starts again, because the files the second
 * approver would be relying on are no longer the files the first one saw.
 */

/** Two ordinary admins, or one super admin, release a delivery. */
export const APPROVALS_REQUIRED = 2;

export type DeliveryApproval = {
  email: string;
  memberId: string | null;
  isSuperAdmin: boolean;
  note: string | null;
  at: string;
};

export type ApprovalState = {
  version: number;
  approvals: DeliveryApproval[];
  /** True when the work may be sent to the client. */
  satisfied: boolean;
  /** How many more admins are needed, 0 once satisfied. */
  outstanding: number;
  /** Released by a single super admin rather than by a pair. */
  bySuperAdmin: boolean;
};

type ApprovalRow = {
  approver_email: string;
  approver_member_id: string | null;
  is_super_admin: boolean;
  note: string | null;
  created_at: string;
};

function evaluate(version: number, rows: ApprovalRow[]): ApprovalState {
  const approvals = rows.map((row) => ({
    email: row.approver_email,
    memberId: row.approver_member_id,
    isSuperAdmin: row.is_super_admin,
    note: row.note,
    at: row.created_at,
  }));
  const bySuperAdmin = approvals.some((approval) => approval.isSuperAdmin);
  const satisfied = bySuperAdmin || approvals.length >= APPROVALS_REQUIRED;
  return {
    version,
    approvals,
    satisfied,
    outstanding: satisfied ? 0 : APPROVALS_REQUIRED - approvals.length,
    bySuperAdmin,
  };
}

/** The version a delivery is currently being reviewed at. */
export async function deliveryVersion(deliveryId: string) {
  const row = await glashMaybeOne<{ current_version: number | null }>(
    `select current_version from public.client_deliveries where id = $1`,
    [deliveryId],
  ).catch(() => null);
  return Number(row?.current_version || 1);
}

export async function getApprovalState(deliveryId: string, version?: number): Promise<ApprovalState> {
  const at = version ?? (await deliveryVersion(deliveryId));
  const rows = await glashQuery<ApprovalRow>(
    `select approver_email, approver_member_id, is_super_admin, note, created_at::text
       from public.client_delivery_approvals
      where delivery_id = $1 and version = $2
      order by created_at`,
    [deliveryId, at],
  ).catch(() => []);
  return evaluate(at, rows);
}

/**
 * Records one person's sign-off and reports where the delivery now stands.
 *
 * Pressing approve twice is not two approvals: the unique index keeps one row
 * per person per version, so a quorum can never be reached alone.
 */
export async function recordApproval(input: {
  deliveryId: string;
  email: string;
  memberId?: string | null;
  isSuperAdmin?: boolean;
  note?: string | null;
  version?: number;
}): Promise<ApprovalState> {
  const version = input.version ?? (await deliveryVersion(input.deliveryId));
  await glashQuery(
    `insert into public.client_delivery_approvals
       (delivery_id, version, approver_email, approver_member_id, is_super_admin, note)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (delivery_id, version, lower(approver_email)) do update
       set note = coalesce(excluded.note, public.client_delivery_approvals.note),
           is_super_admin = excluded.is_super_admin`,
    [
      input.deliveryId,
      version,
      input.email.trim().toLowerCase(),
      input.memberId || null,
      Boolean(input.isSuperAdmin),
      typeof input.note === "string" ? input.note.slice(0, 1000) : null,
    ],
  );
  return getApprovalState(input.deliveryId, version);
}

/** Withdraws one person's sign-off, for when a reviewer changes their mind. */
export async function withdrawApproval(deliveryId: string, email: string, version?: number) {
  const at = version ?? (await deliveryVersion(deliveryId));
  await glashQuery(
    `delete from public.client_delivery_approvals
      where delivery_id = $1 and version = $2 and lower(approver_email) = lower($3)`,
    [deliveryId, at, email],
  );
  return getApprovalState(deliveryId, at);
}

/**
 * Clears the quorum because the work changed. Called when a delivery goes back
 * for revision or a new version is opened: approving version 2 has to be a
 * decision somebody actually made about version 2.
 */
export async function clearApprovals(deliveryId: string, version?: number) {
  if (version === undefined) {
    await glashQuery(`delete from public.client_delivery_approvals where delivery_id = $1`, [deliveryId]);
    return;
  }
  await glashQuery(
    `delete from public.client_delivery_approvals where delivery_id = $1 and version = $2`,
    [deliveryId, version],
  );
}

/** A sentence for the reviewer: what has happened and what is still needed. */
export function approvalSummary(state: ApprovalState) {
  if (state.satisfied) {
    return state.bySuperAdmin
      ? "Approved by a super admin and cleared to send."
      : `Approved by ${state.approvals.length} admins and cleared to send.`;
  }
  if (!state.approvals.length) return "Needs two admin approvals, or one super admin, before it can be sent.";
  return `${state.approvals.length} of ${APPROVALS_REQUIRED} approvals. One more admin, or a super admin, releases it.`;
}
