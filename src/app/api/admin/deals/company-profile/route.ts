/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { contentDisposition } from "@/lib/content-disposition";
import { rangeResponse } from "@/lib/http-range";
import { getSupabaseAdmin } from "@/lib/supabase";
import { glashQuery } from "@/lib/glashdb/postgres";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";
import { companyProfilePageText } from "@/lib/company-profile-text";
import { logActivity } from "@/lib/activity-log";
import {
  COMPANY_PROFILE_MAX_BYTES,
  COMPANY_PROFILE_PREFIX,
  DEALS_ASSETS_BUCKET,
  companyProfileBytes,
  currentCompanyProfile,
} from "@/lib/deal-company-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PERMISSION = "deals.proposals";
const noStore = { "Cache-Control": "private, no-store" };

function safeName(name: string) {
  const base = name.replace(/[\u0000-\u001f\u007f"\\/]/g, "").trim().slice(0, 120) || "CDS-Space-company-profile.pdf";
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}

/** The current profile's details, or the file itself with ?download=1. */
export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;
  const profile = await currentCompanyProfile();
  if (req.nextUrl.searchParams.get("download") === "1") {
    if (!profile) return NextResponse.json({ ok: false, error: "No company profile has been uploaded." }, { status: 404 });
    const bytes = await companyProfileBytes(profile).catch(() => null);
    if (!bytes) return NextResponse.json({ ok: false, error: "The company profile could not be read." }, { status: 404 });
    // The same range-capable response the shared link serves, so the admin
    // page reads the document exactly as a client does.
    const range = rangeResponse({
      bytes,
      rangeHeader: req.headers.get("range"),
      contentType: "application/pdf",
      disposition: contentDisposition(
        safeName(profile.file_name),
        req.nextUrl.searchParams.get("attachment") === "1" ? "attachment" : "inline",
      ),
      etag: `"${profile.storage_path.split("/").pop()}-${bytes.byteLength}"`,
      cacheControl: "private, max-age=3600",
    });

    if (req.headers.get("if-none-match") === range.headers.ETag) {
      return new NextResponse(null, { status: 304, headers: range.headers });
    }

    return new NextResponse(range.status === 416 ? null : new Uint8Array(range.body), {
      status: range.status,
      headers: range.headers,
    });
  }
  return NextResponse.json({ ok: true, profile }, { headers: noStore });
}

/** Upload or replace the company profile. PDF only. */
export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  const { session, denied } = await requireAdmin(req, PERMISSION);
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ ok: false, error: "Choose a PDF." }, { status: 400 });
    if (!/\.pdf$/i.test(file.name)) return NextResponse.json({ ok: false, error: "The company profile must be a PDF." }, { status: 400 });
    const safe = await assertSafeUpload(file, { allow: ["pdf"], maxBytes: COMPANY_PROFILE_MAX_BYTES });
    const storagePath = `${COMPANY_PROFILE_PREFIX}${randomUUID()}.pdf`;
    const storage = getSupabaseAdmin() as any;
    const { error } = await storage.storage.from(DEALS_ASSETS_BUCKET).upload(storagePath, safe.buffer, { contentType: "application/pdf", upsert: false });
    if (error) throw new Error(error.message || "The file could not be stored.");

    const previous = await currentCompanyProfile();
    await glashQuery(
      `insert into public.deal_company_profile (id, storage_path, file_name, size_bytes, uploaded_by, uploaded_at)
       values ('global', $1, $2, $3, $4, now())
       on conflict (id) do update set storage_path = excluded.storage_path, file_name = excluded.file_name,
         size_bytes = excluded.size_bytes, uploaded_by = excluded.uploaded_by, uploaded_at = now()`,
      [storagePath, safeName(file.name), safe.buffer.byteLength, session.name || session.email],
    );
    // Reading twenty pages out of a ten megabyte document takes half a minute,
    // and the first visitor reading in another language should not be the one
    // who waits for it. Started here and not waited on: a failure costs
    // nothing, because the text endpoint reads it on demand anyway.
    void currentCompanyProfile()
      .then((saved) => (saved ? companyProfilePageText(saved) : null))
      .catch(() => undefined);

    // The replaced file is no longer reachable from anywhere, so it goes.
    if (previous?.storage_path && previous.storage_path !== storagePath) {
      await storage.storage.from(DEALS_ASSETS_BUCKET).remove([previous.storage_path]).catch(() => undefined);
    }
    await logActivity({ action: "deals.company_profile.upload", page: "deals/proposals", resource_type: "deal_company_profile", resource_id: "global", resource_label: safeName(file.name) });
    return NextResponse.json({ ok: true, profile: await currentCompanyProfile() }, { headers: noStore });
  } catch (error) {
    const status = error instanceof UploadSecurityError ? error.status : 500;
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "The company profile could not be uploaded." }, { status });
  }
}

/** Turns the share link on or off. The token itself never changes. */
export async function PATCH(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;
  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const enabled = (body as Record<string, unknown>).share_enabled !== false;

  const profile = await currentCompanyProfile();
  if (!profile) return NextResponse.json({ ok: false, error: "No company profile has been uploaded." }, { status: 404 });

  // A profile uploaded before sharing existed has no token yet; it gets one
  // now and keeps it, so a link already sent goes on working.
  await glashQuery(
    `update public.deal_company_profile
        set share_enabled = $1,
            share_token = coalesce(share_token, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
      where id = 'global'`,
    [enabled],
  );
  await logActivity({
    action: enabled ? "deals.company_profile.share_on" : "deals.company_profile.share_off",
    page: "deals/company-profile",
    resource_type: "deal_company_profile",
    resource_id: "global",
    resource_label: profile.file_name,
  });
  return NextResponse.json({ ok: true, profile: await currentCompanyProfile() }, { headers: noStore });
}

export async function DELETE(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;
  const profile = await currentCompanyProfile();
  if (profile) {
    await glashQuery(`delete from public.deal_company_profile where id = 'global'`);
    const storage = getSupabaseAdmin() as any;
    await storage.storage.from(DEALS_ASSETS_BUCKET).remove([profile.storage_path]).catch(() => undefined);
    await logActivity({ action: "deals.company_profile.remove", page: "deals/proposals", resource_type: "deal_company_profile", resource_id: "global", resource_label: profile.file_name });
  }
  return NextResponse.json({ ok: true, profile: null }, { headers: noStore });
}
