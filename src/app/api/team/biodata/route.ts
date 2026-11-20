import { NextRequest, NextResponse } from "next/server";

import { getTeamSession } from "@/lib/team-auth";
import {
  biodataIsComplete,
  cleanBiodataInput,
  confirmBankDetails,
  missingFrom,
  readOwnBiodata,
  saveBiodataDraft,
  submitBiodata,
} from "@/lib/team-biodata";

/**
 * A team member's own biodata.
 *
 * Everything here is scoped to the person asking and nothing takes a team
 * member id from the request. There is no version of this where somebody
 * names whose record they want: the session says who they are, and that is
 * the only record they can reach.
 *
 * Saving and submitting are separate, as they are everywhere else in the
 * product. Autosave keeps a draft so an hour of typing is not lost to a
 * refresh, and nothing counts as done until the person says it is.
 *
 * Confirming the account details is a third, deliberate act, because it
 * cannot be undone by the person who performs it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const record = await readOwnBiodata(session.id);
  return NextResponse.json({
    ok: true,
    record,
    missing: missingFrom(record),
    complete: biodataIsComplete(record),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action || "save");

  if (action === "save") {
    const record = await saveBiodataDraft(session.id, cleanBiodataInput(body));
    return NextResponse.json({
      ok: true,
      record,
      missing: missingFrom(record),
      complete: biodataIsComplete(record),
      saved_at: new Date().toISOString(),
    }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (action === "confirm_bank") {
    const result = await confirmBankDetails({
      teamMemberId: session.id,
      bankName: String(body.bank_name || ""),
      accountName: String(body.bank_account_name || ""),
      accountNumber: String(body.bank_account_number || ""),
    });
    if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
    return NextResponse.json({
      ok: true,
      record: result.record,
      missing: missingFrom(result.record),
      complete: biodataIsComplete(result.record),
    }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (action === "submit") {
    // Save whatever is on screen first, so submitting cannot be refused for a
    // field the person has filled in but the autosave has not yet sent.
    if (body.record && typeof body.record === "object") {
      await saveBiodataDraft(session.id, cleanBiodataInput(body.record as Record<string, unknown>));
    }
    const result = await submitBiodata(session.id);
    if (!result.ok) {
      return NextResponse.json({
        ok: false,
        error: "Some of this is still missing.",
        missing: result.missing,
      }, { status: 400 });
    }
    return NextResponse.json({ ok: true, record: result.record, missing: [], complete: true });
  }

  return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
}
