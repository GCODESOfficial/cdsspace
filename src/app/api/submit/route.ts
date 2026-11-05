import { NextResponse } from "next/server";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { publicFormGate } from "@/lib/security/public-form-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The public career application form.
 *
 * This inserted the request body into the applications table exactly as it
 * arrived, so every key a caller chose to send became a column it was asking
 * the database to write, and nothing limited how often or how large. The row
 * is now assembled from the columns this form owns, each bounded, and
 * anything else in the body is ignored rather than handed to the database.
 */
const TEXT_COLUMNS = [
  "legal_name", "role", "email", "sex", "nationality", "state_of_origin",
  "local_government_area", "education_level", "team_description", "core_value",
  "reason_for_long_term", "two_year_plan", "prayer_willingness", "religion_view",
  "family_name", "family_phone", "family_relationship",
  "non_family_name", "non_family_phone", "non_family_relationship", "non_family_occupation",
  "home_address", "commute_minutes", "transport_cost",
  "role_fit_question_1", "role_fit_question_2", "role_fit_question_3", "portfolio_link",
] as const;

const LIMITS: Partial<Record<(typeof TEXT_COLUMNS)[number], number>> = {
  email: 320, legal_name: 180, role: 180, portfolio_link: 1000,
  team_description: 4000, core_value: 4000, reason_for_long_term: 4000, two_year_plan: 4000,
  role_fit_question_1: 4000, role_fit_question_2: 4000, role_fit_question_3: 4000,
};

function text(value: unknown, limit: number): string | null {
  const flattened = Array.isArray(value)
    ? value.filter((item) => typeof item === "string").join(", ")
    : value;
  if (typeof flattened !== "string") return null;
  const trimmed = flattened.trim().slice(0, limit);
  return trimmed || null;
}

/** A date the column will accept, or nothing. */
function isoDate(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : raw;
}

export async function POST(req: Request) {
  const gate = await publicFormGate(req, { bucket: "form-application", limit: 6 });
  if (!gate.ok) return gate.response;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid submission." }, { status: 400 });
    }
    const incoming = body as Record<string, unknown>;

    const values: Array<string | null> = TEXT_COLUMNS.map((column) => text(incoming[column], LIMITS[column] ?? 500));
    const email = values[TEXT_COLUMNS.indexOf("email")];
    const legalName = values[TEXT_COLUMNS.indexOf("legal_name")];
    if (!legalName || !email || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/.test(email)) {
      return NextResponse.json({ error: "A name and a valid email address are required." }, { status: 400 });
    }

    const columns = [...TEXT_COLUMNS, "date_of_birth"];
    const parameters: Array<string | null> = [...values, isoDate(incoming.date_of_birth)];
    const placeholders = parameters.map((_, index) => `$${index + 1}`).join(", ");

    await glashMaybeOne(
      `insert into public.applications (${columns.join(", ")}) values (${placeholders}) returning id`,
      parameters,
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[applications] submission failed:", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "The application could not be saved." }, { status: 500 });
  }
}
