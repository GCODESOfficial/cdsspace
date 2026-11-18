import { NextRequest, NextResponse } from "next/server";
import { activeResearchRun, advanceResearchRun } from "@/lib/prospect-research-runner";
import { runDomainDiscoveryPass } from "@/lib/prospect-domain-discovery";
import { runContactDiscoveryPass } from "@/lib/prospect-contact-discovery";
import { cronRequestAllowed } from "@/lib/security/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Advances an active prospect research run.
 *
 * The admin page no longer drives research, so this keeps it moving even when
 * nobody is signed in. Ordinary admin traffic does the same thing, so a
 * missed schedule only slows the work rather than stopping it.
 */
function authorized(req: NextRequest) {
  // Shared so that a missing secret fails shut in production here and
  // everywhere else at once. See src/lib/security/cron-auth.ts.
  return cronRequestAllowed(req);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);

  // The sweep only works while a research run is going. Started deliberately,
  // it advances; stopped, the schedule costs nothing and touches nothing. That
  // keeps spending a decision somebody makes rather than a timer.
  const run = await activeResearchRun();
  if (!run) {
    return NextResponse.json({ ok: true, idle: true, reason: "No research run is active.", run: null });
  }

  const batches = Number(url.searchParams.get("batches") || 2);
  const result = await advanceResearchRun({ batches: Number.isFinite(batches) ? batches : 2, budgetMs: 60_000 });

  // Domain discovery rides along on the same schedule. It costs no model
  // tokens, and every website it finds turns a dead register row into a
  // company worth researching. `discover=0` turns it off for a sweep.
  const discoverLimit = Number(url.searchParams.get("discover") ?? 25);
  const discovery = Number.isFinite(discoverLimit) && discoverLimit > 0
    ? await runDomainDiscoveryPass({ limit: discoverLimit, actor: "cron" }).catch(() => null)
    : null;

  // Contact discovery rides along too: it reads a company's own pages for the
  // addresses it publishes, which costs no model tokens and is what makes a
  // researched company actually reachable. `contacts=0` turns it off.
  const contactLimit = Number(url.searchParams.get("contacts") ?? 20);
  const contacts = Number.isFinite(contactLimit) && contactLimit > 0
    ? await runContactDiscoveryPass({ limit: contactLimit, actor: "cron" }).catch(() => null)
    : null;

  return NextResponse.json({
    ok: true,
    ...result,
    discovery: discovery ? { checked: discovery.checked, found: discovery.found, remaining: discovery.remaining } : null,
    contacts: contacts ? { checked: contacts.checked, found: contacts.found, patterned: contacts.patterned, emails: contacts.emails, remaining: contacts.remaining } : null,
    run,
  });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
