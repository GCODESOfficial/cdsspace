/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { getSupabaseAdmin } from "@/lib/supabase";
import { buildDealProposalPdf, dealProposalFileName, type DealProposalDocument } from "@/lib/deal-proposal-pdf";
import { proposalKind, normalizeDeck } from "@/lib/proposal-deck";

/**
 * The CDS Space company profile (one PDF, uploaded on the Proposals page) and
 * the proposal PDF, as email attachments. Both live in the private
 * deals-assets bucket or are built on the server; nothing is fetched by URL.
 */

export const DEALS_ASSETS_BUCKET = "deals-assets";
export const COMPANY_PROFILE_PREFIX = "company-profile/";
export const COMPANY_PROFILE_MAX_BYTES = 20 * 1024 * 1024;

export type CompanyProfile = {
  storage_path: string;
  file_name: string;
  size_bytes: number;
  uploaded_by: string | null;
  uploaded_at: string;
  /** The profile's permanent public address, which never names the storage object. */
  share_token: string | null;
  share_enabled: boolean;
  /** How many pages have been rendered, and where they live. */
  page_count: number;
  pages_prefix: string | null;
  pages_version: string | null;
};

/** Where one rendered page of the profile is stored. */
export function companyProfilePagePath(prefix: string, page: number) {
  return `${prefix}/page-${String(page).padStart(3, "0")}.webp`;
}

/** The bytes of one rendered page, or null when it has not been rendered. */
export async function companyProfilePageBytes(profile: CompanyProfile, page: number) {
  if (!profile.pages_prefix || page < 1 || page > profile.page_count) return null;
  const storage = getSupabaseAdmin() as any;
  const { data, error } = await storage.storage
    .from(DEALS_ASSETS_BUCKET)
    .download(companyProfilePagePath(profile.pages_prefix, page));
  if (error || !data) return null;
  return Buffer.from(await (data as Blob).arrayBuffer());
}

export async function currentCompanyProfile() {
  return glashMaybeOne<CompanyProfile>(
    `select storage_path, file_name, size_bytes::float8 as size_bytes, uploaded_by, uploaded_at,
            share_token, coalesce(share_enabled, false) as share_enabled,
            coalesce(page_count, 0) as page_count, pages_prefix, pages_version
       from public.deal_company_profile where id = 'global'`,
  ).catch(() => null);
}

/** The profile behind its share link, when sharing is on. */
export async function sharedCompanyProfile(token: string) {
  if (!/^[A-Za-z0-9_-]{24,120}$/.test(token)) return null;
  return glashMaybeOne<CompanyProfile>(
    `select storage_path, file_name, size_bytes::float8 as size_bytes, uploaded_by, uploaded_at,
            share_token, coalesce(share_enabled, false) as share_enabled,
            coalesce(page_count, 0) as page_count, pages_prefix, pages_version
       from public.deal_company_profile where share_token = $1 and coalesce(share_enabled, false) = true`,
    [token],
  ).catch(() => null);
}

export async function companyProfileBytes(profile: CompanyProfile) {
  const storage = getSupabaseAdmin() as any;
  const { data, error } = await storage.storage.from(DEALS_ASSETS_BUCKET).download(profile.storage_path);
  if (error || !data) throw new Error("The company profile could not be read. Upload it again on the Proposals page.");
  return Buffer.from(await (data as Blob).arrayBuffer());
}

/** The proposal as a PDF, exactly as the download button produces it in English. */
export async function proposalPdf(proposal: DealProposalDocument & { cover_storage_path?: string | null; cover_mime_type?: string | null }) {
  let cover: { bytes: Uint8Array; mime: string } | null = null;
  if (proposal.cover_storage_path) {
    const storage = getSupabaseAdmin() as any;
    const { data } = await storage.storage.from(DEALS_ASSETS_BUCKET).download(proposal.cover_storage_path);
    if (data) cover = { bytes: new Uint8Array(await (data as Blob).arrayBuffer()), mime: proposal.cover_mime_type || "image/webp" };
  }
  // The kind decides the artwork and the starting copy, so leaving it out
  // prints a Christmas offer with the standard deck's illustrations.
  const deck = normalizeDeck((proposal as any).deck, {
    brandName: proposal.brand_name, focusArea: proposal.focus_area, title: proposal.title,
    kind: proposalKind((proposal as any).kind),
  });
  const pdf = await buildDealProposalPdf({ ...proposal, deck }, cover);
  return { filename: dealProposalFileName(proposal), content: Buffer.from(new Uint8Array(pdf)), contentType: "application/pdf" };
}
