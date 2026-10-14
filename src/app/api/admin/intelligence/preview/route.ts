import { NextRequest, NextResponse } from "next/server";
import { getAdminSession, type AdminSession } from "@/lib/admin-session";
import { hasPermission } from "@/lib/admin-permissions";
import { assertTrustedMutationOrigin, sanitizeIntelligenceHtml } from "@/lib/intelligence/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function canManage(session: AdminSession) {
  return session.role === "super_admin" || hasPermission(session.permissions, "blog");
}

/**
 * Sanitizes draft article HTML so the editor can show a true preview.
 *
 * The public page renders `sanitizeIntelligenceHtml(post.content)`, and the
 * sanitizer is server-only, so a preview built in the browser from the raw
 * editor output would be a different document from the published one. Running
 * the same function here means the preview shows exactly what readers get,
 * including anything the sanitizer strips.
 */
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  if (!session || !canManage(session)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!assertTrustedMutationOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Untrusted request origin" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const html = sanitizeIntelligenceHtml(body?.content);
  // Reading time the same way the save route derives it, so the preview does
  // not promise a different number from the published page.
  const words = html.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean).length;

  return NextResponse.json({
    ok: true,
    html,
    words,
    readingTime: Math.max(1, Math.round(words / 200)),
    removedSomething: html.length < String(body?.content || "").length,
  });
}
