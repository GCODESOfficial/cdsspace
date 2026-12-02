import { supabaseAdmin } from "@/lib/supabase";
import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-session";
import { hasPermission } from "@/lib/admin-permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Characters a spreadsheet treats as the start of a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Every job application, as a spreadsheet.
 *
 * This answered anyone who asked. A plain browser request to this path
 * downloaded every applicant's name, email, the role they wanted and every
 * field they filled in, with no sign-in of any kind. It is now behind the
 * same session and permission as the page that links to it.
 */
export async function GET() {
  const session = await getAdminSession();
  if (!session || (session.role !== "super_admin" && !hasPermission(session.permissions || [], "applicants.view"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!supabaseAdmin) {
    return NextResponse.json({ error: "Supabase client not initialized" }, { status: 500 });
  }

  // The table keeps a column per answer. The previous version asked for a
  // `fields` column that does not exist, so this endpoint answered with a
  // database error rather than a spreadsheet.
  const { data, error } = await supabaseAdmin
    .from("applications")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: "The export could not be built." }, { status: 500 });

  const rowsIn = (data ?? []) as Array<Record<string, unknown>>;
  const allKeys = new Set<string>();
  for (const row of rowsIn) for (const key of Object.keys(row)) allKeys.add(key);
  const headers = ["created_at", ...Array.from(allKeys).filter((key) => key !== "created_at")];

  const rows = [headers.join(",")];
  for (const row of rowsIn) {
    const line = headers
      .map((header) => {
        const raw = row[header];
        const value = raw === null || raw === undefined
          ? ""
          : typeof raw === "object" ? JSON.stringify(raw) : String(raw);
        // A cell that opens with a formula character is prefixed, so opening
        // the export in a spreadsheet cannot execute what an applicant typed.
        const safe = FORMULA_START.test(value) ? `'${value}` : value;
        return `"${safe.replaceAll('"', '""')}"`;
      })
      .join(",");
    rows.push(line);
  }

  const csv = rows.join("\n");
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="applications.csv"`,
    },
  });
}
