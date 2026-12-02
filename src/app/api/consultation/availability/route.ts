import { NextRequest, NextResponse } from "next/server";
import { glashQuery } from "@/lib/glashdb/postgres";
import { CONSULTATION_MINUTES } from "@/lib/consultation-slots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Which consultation slots are already taken.
 *
 * Returns the start instants alone, never who booked them: this is a public
 * endpoint and the only thing a stranger needs to know is that an hour is
 * unavailable. The form uses it to grey out hours before anyone types, and the
 * booking itself is still checked again on submit, because the answer here can
 * be a few seconds stale.
 */
export async function GET(req: NextRequest) {
  const from = req.nextUrl.searchParams.get("from");
  const to = req.nextUrl.searchParams.get("to");
  if (!from || !to || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
    return NextResponse.json({ ok: false, error: "A from and to instant are required." }, { status: 400 });
  }

  // A window wider than a season would return more than any form can show.
  const span = Date.parse(to) - Date.parse(from);
  if (span <= 0 || span > 100 * 24 * 60 * 60 * 1000) {
    return NextResponse.json({ ok: false, error: "That date range is not usable." }, { status: 400 });
  }

  const rows = await glashQuery<{ scheduled_at: string }>(
    `select scheduled_at
       from public.consultation_requests
      where scheduled_at is not null
        and status <> 'archived'
        and scheduled_at >= $1::timestamptz
        and scheduled_at < $2::timestamptz
      order by scheduled_at`,
    [from, to],
  ).catch(() => []);

  return NextResponse.json({
    ok: true,
    minutes: CONSULTATION_MINUTES,
    taken: rows.map((row) => new Date(row.scheduled_at).toISOString()),
  });
}
