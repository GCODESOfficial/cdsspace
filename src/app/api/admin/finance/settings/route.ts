import { NextRequest, NextResponse } from "next/server";
import { getAdminSessionAsync } from "@/app/api/admin-check/route";
import { financeDb, requireFinanceAdminAsync } from "@/lib/finance/api-auth";
import { isFinanceCurrency } from "@/lib/finance/currency-display";
import { logActivity } from "@/lib/activity-log";
import { glashMaybeOne } from "@/lib/glashdb/postgres";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const denied = await requireFinanceAdminAsync(request, "finance");
  if (denied) return denied;
  const { data, error } = await financeDb().from("finance_preferences").select("*").eq("id", "global").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ settings: data });
}

export async function PATCH(request: NextRequest) {
  const denied = await requireFinanceAdminAsync(request, "finance");
  if (denied) return denied;
  const session = await getAdminSessionAsync(request);
  const body = await request.json().catch(() => ({}));
  if (!isFinanceCurrency(body.display_currency)) {
    return NextResponse.json({ error: "Choose a supported finance currency." }, { status: 400 });
  }
  // An explicit insert-or-update. The query builder's upsert ran as a plain
  // insert against the existing "global" row, so every change failed on the
  // primary key and the selector snapped back to the previous currency.
  let data;
  try {
    data = await glashMaybeOne<Record<string, unknown>>(
      `insert into public.finance_preferences (id, display_currency, updated_at, updated_by)
       values ('global', $1, now(), $2)
       on conflict (id) do update
         set display_currency = excluded.display_currency,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by
       returning *`,
      [body.display_currency, session?.email || null],
    );
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The currency could not be saved." }, { status: 500 });
  }
  await logActivity({ action: "finance.display_currency.update", page: "finance", resource_type: "finance_preferences", resource_id: "global", resource_label: body.display_currency });
  return NextResponse.json({ settings: data });
}

