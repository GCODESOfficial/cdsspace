import { NextRequest, NextResponse } from "next/server";
import { dispatchPendingClientNotifications } from "@/lib/notification-delivery";
import { flushNotificationEmailBatches } from "@/lib/notification-email-batching";
import { cronRequestAllowed } from "@/lib/security/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sweeps client notices that no route delivered inline, so nothing raised
 * anywhere in the platform stays trapped in the bell.
 */
function authorized(req: NextRequest) {
  // Shared so that a missing secret fails shut in production here and
  // everywhere else at once. See src/lib/security/cron-auth.ts.
  return cronRequestAllowed(req);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  try {
    const dryRun = new URL(req.url).searchParams.get("dryRun") === "1";
    const result = await dispatchPendingClientNotifications({ dryRun });
    // Summaries for anyone whose quiet window has closed.
    const batches = await flushNotificationEmailBatches({ dryRun });
    return NextResponse.json({ ok: true, ...result, batches });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Dispatch failed." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
