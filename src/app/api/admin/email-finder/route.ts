import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { buildCandidates, usableDomain, type NamedPerson } from "@/lib/email-candidates";
import { verifyAddresses } from "@/lib/email-verify";
import { huntCompanyEmails } from "@/lib/prospect-email-hunt";

/**
 * Finding a way to email a company, from anywhere that sends email.
 *
 * The prospect composer had this and nothing else did, so every other surface
 * that sends mail left the person to find an address by hand. This is the same
 * work behind one endpoint: read the company's public pages, then build the
 * addresses it probably has and put each one to its own mail server.
 *
 * It answers with the two kinds kept apart. Found addresses were read off a
 * page and can be used as they are. Likely addresses were built from a pattern
 * and are only ever offered: an address a mail server failed to reject is
 * still a guess, and a caller that merges the two produces a list that looks
 * checked and is not.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A live crawl plus a conversation with a mail server.
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  }
  const { denied, session } = await requireAdmin(req, "deals.prospects");
  if (denied || !session) return denied || NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  // The cost is ours whichever company is searched, so the limit is per person.
  const rate = checkIntelligenceRateLimit(`email-finder:${session.email}`, 40, 60 * 60 * 1000);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, error: "Email search limit reached for this hour. Try again shortly." }, { status: 429 });
  }

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const companyName = String(body.company_name || "").trim().slice(0, 200);
  const domain = usableDomain(String(body.domain || body.website || ""));
  if (!domain) {
    return NextResponse.json({
      ok: false,
      error: "A company website is needed to search for addresses. A free mailbox provider cannot be searched.",
    }, { status: 400 });
  }

  const people: NamedPerson[] = Array.isArray(body.people)
    ? (body.people as Array<Record<string, unknown>>)
      .map((person) => ({
        fullName: String(person?.full_name || person?.fullName || "").trim().slice(0, 120),
        jobTitle: String(person?.job_title || person?.jobTitle || "").trim().slice(0, 120) || null,
      }))
      .filter((person) => person.fullName)
      .slice(0, 12)
    : [];

  const known = Array.isArray(body.known)
    ? (body.known as unknown[]).map((value) => String(value || "").trim().toLowerCase()).filter(Boolean).slice(0, 50)
    : [];

  // What the company published. This is the part that produces addresses a
  // person could have found themselves, so it runs first and always.
  let found: Awaited<ReturnType<typeof huntCompanyEmails>> | null = null;
  try {
    found = await huntCompanyEmails({ companyName: companyName || domain, domain, website: `https://${domain}`, country: null });
  } catch {
    found = null;
  }

  const candidates = buildCandidates({
    domain,
    people,
    known: [...known, ...(found?.emails || []).map((entry) => entry.email)],
    limit: 48,
  });

  const checked = candidates.length
    ? await verifyAddresses({ domain, emails: candidates.map((candidate) => candidate.email), limit: 48 })
    : { verdicts: [], catchAll: false, checked: false, note: "" };

  const byEmail = new Map(checked.verdicts.map((verdict) => [verdict.email, verdict]));
  const guesses = candidates
    .map((candidate) => ({ ...candidate, ...(byEmail.get(candidate.email) || { state: "unknown" as const, detail: "Not checked." }) }))
    .filter((candidate) => candidate.state !== "invalid")
    .sort((a, b) => (a.state === b.state ? 0 : a.state === "valid" ? -1 : 1))
    .slice(0, 24);

  return NextResponse.json({
    ok: true,
    domain,
    found: found?.emails || [],
    visited: found?.visited || [],
    guesses,
    note: checked.catchAll
      ? "This domain accepts any address, so none of these could be confirmed."
      : checked.note,
  }, { headers: { "Cache-Control": "no-store" } });
}
