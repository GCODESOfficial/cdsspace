import "server-only";

import crypto from "node:crypto";
import { degrees, PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { assertSafeUpload } from "@/lib/upload-security";
import { getGlashDbAdmin } from "@/lib/supabase";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { createPrivateAssetPrefix, isCreatePrivateAssetPath, LETTERHEAD_BUCKET } from "@/lib/create-platform/letterheads";
import type { CreateActor } from "@/lib/create-platform/session";

/**
 * Sign a Doc.
 *
 * Somebody is sent a contract and has to return it signed. Today that means a
 * printer, a pen, a phone camera and a worse copy of the document than the one
 * they were sent. This keeps the original file intact and draws the signature
 * and the stamp onto it, which is why the export goes through pdf-lib rather
 * than rasterising pages: a signed page stays as sharp and as selectable as
 * the page that arrived.
 *
 * Positions are held as percentages of the page. The browser knows the page in
 * CSS pixels at whatever zoom the reader chose, the exporter knows it in PDF
 * points, and neither has to know the other's units for the mark to land in
 * the same place.
 */

/** The same private bucket the letterhead tool uses, with the same per-workspace prefix. */
export const SIGN_BUCKET = LETTERHEAD_BUCKET;
/** A document people actually sign: contracts run long, scans run large. */
export const SIGN_SOURCE_MAX_BYTES = 25 * 1024 * 1024;
/**
 * A signature or stamp arrives as anything from a cut-out PNG to a full
 * resolution phone photo, so the upload limit is generous and the stored copy
 * is shrunk to what a page can actually show.
 */
export const SIGN_MARK_MAX_BYTES = 25 * 1024 * 1024;
/** The longest side a stored signature or stamp keeps. */
export const SIGN_MARK_MAX_DIMENSION = 2000;

/**
 * Checks a signature, stamp or initials image of any size and returns a copy
 * no larger than SIGN_MARK_MAX_DIMENSION on its longest side. The upload gate
 * still refuses decompression bombs (its pixel ceiling stays); only the old
 * hard 2000px refusal is gone.
 */
export async function prepareSignMark(file: Blob) {
  const safe = await assertSafeUpload(file, { allow: ["image"], maxBytes: SIGN_MARK_MAX_BYTES, imageMaxDimension: null });
  const width = safe.width || 0;
  const height = safe.height || 0;
  if (width <= SIGN_MARK_MAX_DIMENSION && height <= SIGN_MARK_MAX_DIMENSION) return safe;
  const resized = sharp(safe.buffer, { failOn: "none" })
    .resize({ width: SIGN_MARK_MAX_DIMENSION, height: SIGN_MARK_MAX_DIMENSION, fit: "inside", withoutEnlargement: true });
  // PNG and WebP keep their transparency; a GIF becomes a PNG; a photo stays JPEG.
  const encoded = safe.contentType === "image/jpeg"
    ? { buffer: await resized.jpeg({ quality: 90, mozjpeg: true }).toBuffer(), contentType: "image/jpeg", ext: "jpg" }
    : safe.contentType === "image/webp"
      ? { buffer: await resized.webp({ quality: 92 }).toBuffer(), contentType: "image/webp", ext: "webp" }
      : { buffer: await resized.png().toBuffer(), contentType: "image/png", ext: "png" };
  const meta = await sharp(encoded.buffer).metadata();
  return { ...safe, ...encoded, width: meta.width, height: meta.height };
}

export type SignPlacementKind = "signature" | "stamp" | "initials" | "date" | "text";
export type SignParticipantStatus = "pending" | "opened" | "signed" | "declined";
export type SignDocumentStatus = "draft" | "awaiting_signatures" | "completed" | "archived";

export type SignPlacement = {
  id: string;
  participantId: string | null;
  kind: SignPlacementKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number | null;
  rotation: number;
  assetUrl: string | null;
  assetName: string | null;
  textValue: string | null;
  isPlaceholder: boolean;
};

export type SignParticipant = {
  id: string;
  role: "owner" | "invitee";
  name: string | null;
  email: string | null;
  status: SignParticipantStatus;
  message: string | null;
  /** The invitation link, which only the owner is ever shown. */
  signUrl: string | null;
  invitedAt: string | null;
  signedAt: string | null;
  declinedReason: string | null;
};

export type SignDocument = {
  id: string;
  title: string;
  sourceKind: "pdf" | "image";
  sourceName: string | null;
  sourceBytes: number;
  pageCount: number;
  pageSizes: Array<{ width: number; height: number }>;
  status: SignDocumentStatus;
  sourceUrl: string;
  signedUrl: string | null;
  signedAt: string | null;
  shareUrl: string | null;
  participants: SignParticipant[];
  placements: SignPlacement[];
  createdAt: string;
  updatedAt: string;
};

const PAGE_FALLBACK = { width: 595, height: 842 };

export function signAssetPrefix(actor: Pick<CreateActor, "kind" | "id">) {
  return `${createPrivateAssetPrefix(actor)}/sign-a-doc`;
}

/** A link nobody can guess and nothing can be derived from. */
export function signToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function storage() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (getGlashDbAdmin() as any).storage.from(SIGN_BUCKET);
}

export async function readSignAsset(path: string): Promise<Buffer> {
  const { data, error } = await storage().download(path);
  if (error || !data) throw new Error(error?.message || "The file could not be read.");
  return Buffer.from(await data.arrayBuffer());
}

export async function putSignAsset(path: string, bytes: Buffer, contentType: string) {
  const { error } = await storage().upload(path, bytes, { contentType, upsert: false });
  if (error) throw new Error(error.message);
  return path;
}

/**
 * Deletes a stored mark image once nothing points at it. A duplicated
 * signature or stamp shares its image with the original, so removing one copy
 * must not take the picture away from the others.
 */
export async function removeSignAsset(path: string | null | undefined) {
  if (!path) return;
  const stillUsed = await glashMaybeOne<{ found: number }>(
    `select 1 as found from public.create_sign_placements where asset_path = $1 limit 1`,
    [path],
  ).catch(() => ({ found: 1 }));
  if (stillUsed) return;
  await storage().remove([path]).catch(() => undefined);
}

/**
 * Copies one mark, keeping its image, size and signer. The copy lands on the
 * page asked for (the same page by default), nudged so it does not hide
 * exactly under the original. `participantId` limits it to that signer's own
 * marks, which is how the signing link uses it.
 */
export async function duplicateSignPlacement(input: {
  documentId: string;
  placementId: string;
  pageCount: number;
  page?: number | null;
  participantId?: string;
}) {
  const source = await glashMaybeOne<any>(
    `select * from public.create_sign_placements
      where id = $2::uuid and document_id = $1::uuid
        and ($3::uuid is null or participant_id = $3::uuid)`,
    [input.documentId, input.placementId, input.participantId || null],
  );
  if (!source) return null;
  const samePage = !input.page || Number(input.page) === Number(source.page_number);
  const page = Math.max(1, Math.min(input.pageCount, Math.trunc(Number(input.page) || Number(source.page_number) || 1)));
  const nudge = (value: unknown, by: number) => {
    const next = Number(value) + (samePage ? by : 0);
    return Math.max(-5, Math.min(95, next > 92 ? Number(value) - by : next));
  };
  return glashMaybeOne<{ id: string }>(
    `insert into public.create_sign_placements
       (document_id, participant_id, kind, page_number, x, y, width, height, rotation,
        asset_path, asset_name, asset_bytes, text_value, is_placeholder)
     values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     returning id::text`,
    [
      input.documentId, source.participant_id, source.kind, page,
      nudge(source.x, 3), nudge(source.y, 4), source.width, source.height, source.rotation || 0,
      source.asset_path, source.asset_name, source.asset_bytes, source.text_value, source.is_placeholder === true,
    ],
  );
}

/**
 * The page geometry of an uploaded file.
 *
 * Read once at upload and stored, because every later preview and every export
 * measures against it, and reopening a 300 page scan to ask its size again is
 * work the record can simply remember.
 */
export async function readPageSizes(input: { kind: "pdf" | "image"; bytes: Buffer; width?: number | null; height?: number | null }) {
  if (input.kind === "image") {
    const width = Number(input.width) > 0 ? Number(input.width) : PAGE_FALLBACK.width;
    const height = Number(input.height) > 0 ? Number(input.height) : PAGE_FALLBACK.height;
    return [{ width, height }];
  }
  const pdf = await PDFDocument.load(input.bytes, { ignoreEncryption: true, updateMetadata: false });
  const sizes = pdf.getPages().map((page) => {
    const { width, height } = page.getSize();
    // A page can carry a rotation of its own, and a reader shows it rotated.
    // The preview and the export have to agree with the reader, not the file.
    const turned = Math.abs(page.getRotation().angle % 180) === 90;
    return turned ? { width: height, height: width } : { width, height };
  });
  return sizes.length ? sizes : [PAGE_FALLBACK];
}

type DocumentRow = {
  id: string;
  owner_kind: string;
  owner_id: string;
  title: string;
  source_kind: "pdf" | "image";
  source_path: string;
  source_name: string | null;
  source_bytes: string;
  page_count: number;
  page_sizes: unknown;
  status: SignDocumentStatus;
  signed_path: string | null;
  signed_name: string | null;
  signed_at: string | null;
  share_token: string | null;
  share_enabled: boolean;
  created_at: string;
  updated_at: string;
};

function publicPlacement(documentId: string, row: Record<string, any>): SignPlacement {
  return {
    id: row.id,
    participantId: row.participant_id || null,
    kind: row.kind,
    page: Number(row.page_number || 1),
    x: Number(row.x),
    y: Number(row.y),
    width: Number(row.width),
    height: row.height === null || row.height === undefined ? null : Number(row.height),
    rotation: Number(row.rotation || 0),
    // Served through the application, never as a storage URL: the mark is as
    // private as the document it sits on.
    assetUrl: row.asset_path
      ? `/api/create/sign/${encodeURIComponent(documentId)}/placement/${encodeURIComponent(row.id)}?v=${encodeURIComponent(String(row.updated_at || ""))}`
      : null,
    assetName: row.asset_name || null,
    textValue: row.text_value || null,
    isPlaceholder: row.is_placeholder === true,
  };
}

function publicParticipant(row: Record<string, any>, includeLink: boolean): SignParticipant {
  return {
    id: row.id,
    role: row.role,
    name: row.name || null,
    email: row.email || null,
    status: row.status,
    message: row.message || null,
    signUrl: includeLink && row.token && row.role === "invitee" ? `/sign-doc/${row.token}` : null,
    invitedAt: row.invited_at || null,
    signedAt: row.signed_at || null,
    declinedReason: row.declined_reason || null,
  };
}

export function publicSignDocument(row: DocumentRow, participants: any[], placements: any[], options?: { includeLinks?: boolean }): SignDocument {
  const includeLinks = options?.includeLinks !== false;
  const sizes = Array.isArray(row.page_sizes) ? (row.page_sizes as Array<{ width: number; height: number }>) : [];
  return {
    id: row.id,
    title: row.title,
    sourceKind: row.source_kind,
    sourceName: row.source_name,
    sourceBytes: Number(row.source_bytes || 0),
    pageCount: Number(row.page_count || sizes.length || 1),
    pageSizes: sizes.length ? sizes : [PAGE_FALLBACK],
    status: row.status,
    sourceUrl: `/api/create/sign/${encodeURIComponent(row.id)}/asset/source?v=${encodeURIComponent(row.updated_at)}`,
    signedUrl: row.signed_path ? `/api/create/sign/${encodeURIComponent(row.id)}/asset/signed?v=${encodeURIComponent(row.signed_at || row.updated_at)}` : null,
    signedAt: row.signed_at,
    shareUrl: row.share_enabled && row.share_token ? `/signed-doc/${row.share_token}` : null,
    participants: participants.map((participant) => publicParticipant(participant, includeLinks)),
    placements: placements.map((placement) => publicPlacement(row.id, placement)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listSignDocuments(actor: Pick<CreateActor, "kind" | "id">) {
  const rows = await glashQuery<DocumentRow & { signer_count: string; signed_count: string }>(
    `select document.*,
            (select count(*) from public.create_sign_participants participant
              where participant.document_id = document.id and participant.role = 'invitee')::text as signer_count,
            (select count(*) from public.create_sign_participants participant
              where participant.document_id = document.id and participant.role = 'invitee'
                and participant.status = 'signed')::text as signed_count
       from public.create_sign_documents document
      where owner_kind = $1 and owner_id = $2 and deleted_at is null
      order by updated_at desc
      limit 200`,
    [actor.kind, actor.id],
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    sourceKind: row.source_kind,
    sourceName: row.source_name,
    pageCount: Number(row.page_count || 1),
    status: row.status,
    signedAt: row.signed_at,
    invitedCount: Number(row.signer_count || 0),
    signedCount: Number(row.signed_count || 0),
    updatedAt: row.updated_at,
  }));
}

/** One document, with everything on it, or null when it is not this owner's. */
export async function getSignDocument(actor: Pick<CreateActor, "kind" | "id">, id: string) {
  const row = await glashMaybeOne<DocumentRow>(
    `select * from public.create_sign_documents
      where id = $3::uuid and owner_kind = $1 and owner_id = $2 and deleted_at is null`,
    [actor.kind, actor.id, id],
  );
  if (!row) return null;
  if (!isCreatePrivateAssetPath(actor, row.source_path)) return null;
  const [participants, placements] = await Promise.all([
    glashQuery<any>(`select * from public.create_sign_participants where document_id = $1::uuid order by role, created_at`, [id]),
    glashQuery<any>(`select * from public.create_sign_placements where document_id = $1::uuid order by page_number, created_at`, [id]),
  ]);
  return { row, document: publicSignDocument(row, participants, placements) };
}

/**
 * The finished document.
 *
 * The original file is reopened and the marks are drawn onto it, so whatever
 * was in it (selectable text, links, the counterparty's own formatting)
 * survives. An uploaded image becomes a single page of its own proportions, so
 * a photographed form comes back as a PDF rather than a picture.
 *
 * A placeholder nobody has filled in is skipped rather than drawn empty, and a
 * text mark is drawn with the standard body face so it stays legible when the
 * page is printed.
 */
export async function buildSignedPdf(input: {
  sourceKind: "pdf" | "image";
  sourceBytes: Buffer;
  pageSizes: Array<{ width: number; height: number }>;
  marks: Array<{
    kind: SignPlacementKind;
    page: number;
    x: number;
    y: number;
    width: number;
    height: number | null;
    rotation: number;
    bytes?: Buffer | null;
    contentType?: string | null;
    text?: string | null;
  }>;
}): Promise<Buffer> {
  let pdf: PDFDocument;

  if (input.sourceKind === "pdf") {
    pdf = await PDFDocument.load(input.sourceBytes, { ignoreEncryption: true, updateMetadata: false });
  } else {
    pdf = await PDFDocument.create();
    const size = input.pageSizes[0] || PAGE_FALLBACK;
    const page = pdf.addPage([size.width, size.height]);
    const image = await embedImage(pdf, input.sourceBytes);
    if (image) page.drawImage(image, { x: 0, y: 0, width: size.width, height: size.height });
  }

  const pages = pdf.getPages();
  const font = await pdf.embedFont("Helvetica");

  for (const mark of input.marks) {
    const page = pages[Math.max(0, Math.min(pages.length - 1, mark.page - 1))];
    if (!page) continue;

    const { width: storedWidth, height: storedHeight } = page.getSize();
    const angle = ((Math.round(page.getRotation().angle) % 360) + 360) % 360;
    const turned = angle === 90 || angle === 270;
    // The placement was made against the page as a reader sees it, which for a
    // scanned page is often not how the page is stored.
    const viewWidth = turned ? storedHeight : storedWidth;
    const viewHeight = turned ? storedWidth : storedHeight;

    const left = (mark.x / 100) * viewWidth;
    const top = (mark.y / 100) * viewHeight;
    const drawWidth = (mark.width / 100) * viewWidth;

    if (mark.kind === "date" || mark.kind === "text") {
      const value = String(mark.text || "").slice(0, 300);
      if (!value) continue;
      // The box a text mark was given sets its type size, so the exported line
      // matches the one placed on screen.
      const size = Math.max(6, Math.min(72, ((mark.height ?? 3.2) / 100) * viewHeight));
      const spot = placeOnPage({ angle, storedWidth, storedHeight, left, top, width: drawWidth, height: size });
      page.drawText(value, {
        x: spot.x,
        y: spot.y,
        size,
        font,
        rotate: degrees(spot.rotate + (mark.rotation || 0)),
      });
      continue;
    }

    if (!mark.bytes?.length) continue;
    const image = await embedImage(pdf, mark.bytes);
    if (!image) continue;
    const ratio = image.height / image.width || 1;
    const drawHeight = mark.height ? (mark.height / 100) * viewHeight : drawWidth * ratio;
    const spot = placeOnPage({ angle, storedWidth, storedHeight, left, top, width: drawWidth, height: drawHeight });
    page.drawImage(image, {
      x: spot.x,
      y: spot.y,
      width: drawWidth,
      height: drawHeight,
      rotate: degrees(spot.rotate + (mark.rotation || 0)),
    });
  }

  return Buffer.from(await pdf.save());
}

/**
 * Where a mark goes, in the page's own coordinates.
 *
 * A person places a mark on the page they can see, measuring from the top
 * left. A PDF stores its content measuring from the bottom left, and a scanned
 * page often carries a rotation so that the two do not even share edges. This
 * converts between the two, and returns the rotation the mark itself needs so
 * that a signature on a sideways page still reads the right way up.
 */
function placeOnPage(input: {
  angle: number;
  storedWidth: number;
  storedHeight: number;
  /** The mark's top left and size, measured on the page as displayed. */
  left: number;
  top: number;
  width: number;
  height: number;
}) {
  const { storedWidth, storedHeight, left, top, width, height } = input;
  switch (input.angle) {
    case 90:
      return { x: top, y: left + width, rotate: -90 };
    case 180:
      return { x: storedWidth - left, y: top + height, rotate: 180 };
    case 270:
      return { x: storedWidth - top, y: storedHeight - left - width, rotate: 90 };
    default:
      return { x: left, y: storedHeight - top - height, rotate: 0 };
  }
}

async function embedImage(pdf: PDFDocument, bytes: Buffer) {
  // PNG first: a signature is cut out, and only PNG carries the transparency
  // that keeps the page showing through around the strokes.
  try {
    return await pdf.embedPng(bytes);
  } catch {
    try {
      return await pdf.embedJpg(bytes);
    } catch {
      return null;
    }
  }
}
