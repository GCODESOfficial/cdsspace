import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { logActivity } from "@/lib/activity-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Contact details a person adds to a prospect by hand.
 *
 * Research finds what a company publishes. This is for what the team learns:
 * the number given on a call, the address a receptionist passed on, the
 * profile nobody linked from the site.
 */

function cleanValue(kind: string, raw: unknown) {
  const value = String(raw || "").trim();
  if (!value) return { error: "Type the detail you want to add." as const };

  if (kind === "email") {
    const email = value.toLowerCase().slice(0, 254);
    if (!EMAIL.test(email)) return { error: "That is not a valid email address." as const };
    return { value: email };
  }
  if (kind === "phone") {
    // Kept as typed apart from stray spacing: a number is easier to dial back
    // in the shape its owner gave it.
    const phone = value.replace(/\s+/g, " ").slice(0, 40);
    if (phone.replace(/\D/g, "").length < 7) return { error: "That does not look like a phone number." as const };
    return { value: phone };
  }
  if (kind === "social") {
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error("scheme");
      return { value: parsed.toString().slice(0, 500) };
    } catch {
      return { error: "That is not a valid link." as const };
    }
  }
  return { value: value.slice(0, 2000) };
}

export async function POST(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "deals.prospects");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const prospectId = String(body.prospectId || "");
  const kind = String(body.kind || "");
  if (!UUID.test(prospectId)) return NextResponse.json({ ok: false, error: "Choose a prospect." }, { status: 400 });
  if (!["email", "phone", "social", "note"].includes(kind)) {
    return NextResponse.json({ ok: false, error: "That is not a kind of contact detail we store." }, { status: 400 });
  }

  const cleaned = cleanValue(kind, body.value);
  if ("error" in cleaned) return NextResponse.json({ ok: false, error: cleaned.error }, { status: 400 });

  const prospect = await glashMaybeOne<{ id: string; display_name: string }>(
    `select id, display_name from public.deal_prospects where id = $1::uuid`,
    [prospectId],
  );
  if (!prospect) return NextResponse.json({ ok: false, error: "Prospect not found." }, { status: 404 });

  // Adding the same address twice is a slip rather than a second contact, so
  // it updates the label instead of erroring.
  const [row] = await glashQuery<{ id: string }>(
    `insert into public.deal_prospect_contact_points (prospect_id, kind, value, label, added_by)
     values ($1::uuid, $2, $3, $4, $5)
     on conflict (prospect_id, kind, lower(value))
       do update set label = excluded.label, updated_at = now()
     returning id::text`,
    [prospectId, kind, cleaned.value, String(body.label || "").trim().slice(0, 120) || null, session.email],
  );

  await logActivity({
    action: "deals.prospect.contact_added",
    page: "deals/pipeline",
    resource_type: "deal_prospect",
    resource_id: prospectId,
    resource_label: prospect.display_name,
    metadata: { kind, added_by: session.email },
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, id: row?.id }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "deals.prospects");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const id = String(body.id || "");
  if (!UUID.test(id)) return NextResponse.json({ ok: false, error: "Choose the detail to remove." }, { status: 400 });

  // Only a hand-added point can be removed here. A researched one comes back
  // on the next pass anyway, so deleting it would be a lie.
  const removed = await glashMaybeOne<{ id: string }>(
    `delete from public.deal_prospect_contact_points where id = $1::uuid returning id::text`,
    [id],
  );
  if (!removed) return NextResponse.json({ ok: false, error: "That detail is no longer there." }, { status: 404 });

  return NextResponse.json({ ok: true });
}
