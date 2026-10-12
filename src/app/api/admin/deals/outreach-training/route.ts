import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { logActivity } from "@/lib/activity-log";
import { glashQuery } from "@/lib/glashdb/postgres";
import {
  addTrainingLesson,
  countryVoiceInstruction,
  deleteCountryNorms,
  deleteTrainingLesson,
  generateCountryNorms,
  getCountryNorms,
  listCountryNorms,
  listTrainingLessons,
  saveCountryNorms,
  setTrainingLessonActive,
} from "@/lib/prospect-country-norms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const PERMISSION = "deals.prospects";

function str(value: unknown, max = 600) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list(value: unknown) {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
}

/**
 * The countries we actually write to, so a country can be researched before
 * the first email to it rather than after.
 */
async function countriesInDirectory() {
  const rows = await glashQuery<{ country: string; companies: string }>(
    `select country, count(*)::text as companies
       from public.prospect_companies
      where country is not null and length(trim(country)) > 1
      group by country
      order by count(*) desc
      limit 120`,
  ).catch(() => []);
  return rows.map((row) => ({ country: row.country, companies: Number(row.companies) || 0 }));
}

export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;

  const preview = str(req.nextUrl.searchParams.get("preview"), 120);
  if (preview) {
    const [norms, lessons] = await Promise.all([getCountryNorms(preview), listTrainingLessons(preview)]);
    return NextResponse.json({ ok: true, norms, lessons, instruction: countryVoiceInstruction(norms, lessons) });
  }

  const [norms, lessons, directory] = await Promise.all([
    listCountryNorms(),
    listTrainingLessons(),
    countriesInDirectory(),
  ]);
  return NextResponse.json({ ok: true, norms, lessons, directory });
}

export async function POST(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, PERMISSION);
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = str(body.action, 40);

  if (action === "research") {
    const country = str(body.country, 120);
    if (!country) return NextResponse.json({ error: "Name the country to research." }, { status: 400 });
    try {
      const norms = await generateCountryNorms(country, { force: Boolean(body.force), actor: session.email });
      if (!norms) return NextResponse.json({ error: "The research came back empty. Try again." }, { status: 502 });
      await logActivity({
        action: "deals.outreach_training.research",
        page: "deals/outreach-training",
        resource_type: "prospect_country_norms",
        resource_label: country,
      });
      return NextResponse.json({ ok: true, norms });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "The research could not be run." }, { status: 502 });
    }
  }

  if (action === "lesson") {
    const lesson = str(body.lesson, 600);
    if (!lesson) return NextResponse.json({ error: "Write the lesson first." }, { status: 400 });
    const id = await addTrainingLesson({
      country: str(body.country, 120) || null,
      kind: str(body.kind, 20),
      lesson,
      createdBy: session.email,
    });
    await logActivity({
      action: "deals.outreach_training.lesson",
      page: "deals/outreach-training",
      resource_type: "prospect_outreach_training",
      resource_label: str(body.country, 120) || "Every country",
    });
    return NextResponse.json({ ok: true, id });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}

export async function PUT(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, PERMISSION);
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;

  if (str(body.lessonId, 80)) {
    await setTrainingLessonActive(str(body.lessonId, 80), body.isActive !== false);
    return NextResponse.json({ ok: true });
  }

  const country = str(body.country, 120);
  if (!country) return NextResponse.json({ error: "Name the country." }, { status: 400 });
  const norms = await saveCountryNorms(
    {
      country,
      summary: str(body.summary),
      greeting: str(body.greeting, 300),
      formality: str(body.formality, 400),
      addressStyle: str(body.addressStyle, 400),
      pace: str(body.pace, 400),
      languageNote: str(body.languageNote, 400),
      prefer: list(body.prefer),
      avoid: list(body.avoid),
      isApproved: body.isApproved !== false,
    },
    session.email,
  );
  await logActivity({
    action: "deals.outreach_training.update",
    page: "deals/outreach-training",
    resource_type: "prospect_country_norms",
    resource_label: country,
  });
  return NextResponse.json({ ok: true, norms });
}

export async function DELETE(req: NextRequest) {
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;

  const lessonId = str(req.nextUrl.searchParams.get("lessonId"), 80);
  if (lessonId) {
    await deleteTrainingLesson(lessonId);
    return NextResponse.json({ ok: true });
  }
  const country = str(req.nextUrl.searchParams.get("country"), 120);
  if (!country) return NextResponse.json({ error: "Nothing to remove." }, { status: 400 });
  await deleteCountryNorms(country);
  return NextResponse.json({ ok: true });
}
