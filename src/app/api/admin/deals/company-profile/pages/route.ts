/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { getSupabaseAdmin } from "@/lib/supabase";
import { glashQuery } from "@/lib/glashdb/postgres";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";
import {
  COMPANY_PROFILE_PREFIX,
  DEALS_ASSETS_BUCKET,
  companyProfilePagePath,
  currentCompanyProfile,
} from "@/lib/deal-company-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PERMISSION = "deals.proposals";
/** A rendered page is an image of one page, not a photograph album. */
const PAGE_MAX_BYTES = 3 * 1024 * 1024;
const MAX_PAGES = 400;

/**
 * Stores the pages of the company profile, rendered by the browser that
 * uploaded it.
 *
 * The server cannot do this itself: rendering a PDF here crashes on most pages
 * of this very document. The admin's browser already has a working renderer,
 * so it draws each page once at upload and posts the images. Readers then
 * fetch a couple of hundred kilobytes per page instead of the whole document,
 * and nothing is rendered on anyone else's machine again.
 */
export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;

  const profile = await currentCompanyProfile();
  if (!profile) return NextResponse.json({ ok: false, error: "Upload the company profile first." }, { status: 404 });

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ ok: false, error: "The pages could not be read." }, { status: 400 });

  const version = String(form.get("version") || "").trim();
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(version)) {
    return NextResponse.json({ ok: false, error: "A render version is required." }, { status: 400 });
  }
  const totalPages = Number(form.get("total") || 0);
  if (!Number.isInteger(totalPages) || totalPages < 1 || totalPages > MAX_PAGES) {
    return NextResponse.json({ ok: false, error: "That page count is not valid." }, { status: 400 });
  }

  // Pages arrive in batches so no single request carries the whole document.
  const prefix = `${COMPANY_PROFILE_PREFIX}pages/${version}`;
  const storage = getSupabaseAdmin() as any;
  const stored: number[] = [];

  try {
    for (const [key, value] of form.entries()) {
      const match = /^page-(\d+)$/.exec(key);
      if (!match || !(value instanceof Blob)) continue;
      const number = Number(match[1]);
      if (!Number.isInteger(number) || number < 1 || number > totalPages) continue;

      const safe = await assertSafeUpload(value, { allow: ["image"], maxBytes: PAGE_MAX_BYTES, imageMaxDimension: 2600 });
      const { error } = await storage.storage
        .from(DEALS_ASSETS_BUCKET)
        .upload(companyProfilePagePath(prefix, number), safe.buffer, { contentType: safe.contentType, upsert: true });
      if (error) throw new Error(error.message);
      stored.push(number);
    }
  } catch (error) {
    const status = error instanceof UploadSecurityError ? error.status : 500;
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "A page could not be stored." }, { status });
  }

  // The profile only points at the new pages once every one of them is in
  // place, so a reader never meets a half rendered document.
  const complete = form.get("complete") === "1";
  if (complete) {
    const previous = profile.pages_prefix;
    await glashQuery(
      `update public.deal_company_profile
          set page_count = $1, pages_prefix = $2, pages_version = $3
        where id = 'global'`,
      [totalPages, prefix, version],
    );
    if (previous && previous !== prefix) {
      const { data: old } = await storage.storage.from(DEALS_ASSETS_BUCKET).list(previous).catch(() => ({ data: null }));
      const paths = (old || []).map((entry: { name: string }) => `${previous}/${entry.name}`);
      if (paths.length) await storage.storage.from(DEALS_ASSETS_BUCKET).remove(paths).catch(() => undefined);
    }
  }

  return NextResponse.json({ ok: true, stored, complete });
}

/** Clears the rendered pages, so the reader falls back to the document itself. */
export async function DELETE(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;
  const profile = await currentCompanyProfile();
  if (profile?.pages_prefix) {
    const storage = getSupabaseAdmin() as any;
    const { data: old } = await storage.storage.from(DEALS_ASSETS_BUCKET).list(profile.pages_prefix).catch(() => ({ data: null }));
    const paths = (old || []).map((entry: { name: string }) => `${profile.pages_prefix}/${entry.name}`);
    if (paths.length) await storage.storage.from(DEALS_ASSETS_BUCKET).remove(paths).catch(() => undefined);
  }
  await glashQuery(`update public.deal_company_profile set page_count = 0, pages_prefix = null, pages_version = null where id = 'global'`);
  return NextResponse.json({ ok: true });
}
