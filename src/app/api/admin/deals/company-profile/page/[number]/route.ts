import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { companyProfilePageBytes, currentCompanyProfile } from "@/lib/deal-company-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PERMISSION = "deals.proposals";

/** One rendered page, for the admin who owns the profile. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ number: string }> }) {
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;

  const { number } = await params;
  const page = Number(number);
  if (!Number.isInteger(page) || page < 1) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const profile = await currentCompanyProfile();
  if (!profile) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const bytes = await companyProfilePageBytes(profile, page);
  if (!bytes) return NextResponse.json({ error: "Not found." }, { status: 404 });

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      ETag: `"${profile.pages_version}-${page}"`,
      Vary: "Cookie",
    },
  });
}
