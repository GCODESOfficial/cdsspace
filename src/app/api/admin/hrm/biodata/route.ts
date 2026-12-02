import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { hasPermission } from "@/lib/admin-permissions";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import {
  bankUnlockHistory,
  listBiodataStanding,
  missingFrom,
  readBiodataFor,
  unlockBankDetails,
  withoutBankAccess,
} from "@/lib/team-biodata";

/**
 * Biodata, from the company's side.
 *
 * The list is the point of this screen: who has not done it and how late they
 * are. Reading one person's record is the secondary use, and it is treated as
 * the sensitive act it is.
 *
 * Two things are held back from someone who only has the HR permission. The
 * full bank account is shown to finance only, because nobody else needs it
 * and a salary account is what gets diverted. The identification number is
 * shown in full only to someone who can manage these records, because a NIN
 * is the single most useful thing on this page to anyone who should not have
 * it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function uuid(value: unknown) {
  const candidate = String(value || "");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate) ? candidate : "";
}

/** Leaves enough to tell two documents apart, and not enough to use one. */
function maskIdentification(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? "****" : `${"*".repeat(value.length - 4)}${value.slice(-4)}`;
}

export async function GET(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "team_biodata.view");
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const id = uuid(req.nextUrl.searchParams.get("member"));
  if (!id) {
    return NextResponse.json({ ok: true, members: await listBiodataStanding() }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const record = await readBiodataFor(id);
  if (!record) return NextResponse.json({ ok: false, error: "This team member has not started their biodata." }, { status: 404 });

  const isSuperAdmin = session.role === "super_admin";
  const canSeeBank = isSuperAdmin || hasPermission(session.permissions || [], "finance.manage");
  const canSeeIdentification = isSuperAdmin || hasPermission(session.permissions || [], "team_biodata.manage");

  const visible = canSeeBank ? record : withoutBankAccess(record);
  return NextResponse.json({
    ok: true,
    record: { ...visible, id_number: canSeeIdentification ? visible.id_number : maskIdentification(visible.id_number) },
    missing: missingFrom(record),
    can_unlock_bank: canSeeBank,
    bank_unlocks: canSeeBank ? await bankUnlockHistory(id) : [],
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  }
  // Opening a salary account back up is a finance decision, not an HR one.
  const { session, denied } = await requireAdmin(req, "finance.manage");
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  if (String(body.action || "") !== "unlock_bank") {
    return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
  }
  const id = uuid(body.team_member_id);
  if (!id) return NextResponse.json({ ok: false, error: "Invalid team member." }, { status: 400 });

  const reason = String(body.reason || "").trim();
  if (reason.length < 4) {
    return NextResponse.json({ ok: false, error: "Say why these are being unlocked. It is kept with the record." }, { status: 400 });
  }

  const result = await unlockBankDetails({ teamMemberId: id, actor: session.email, reason });
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true });
}
