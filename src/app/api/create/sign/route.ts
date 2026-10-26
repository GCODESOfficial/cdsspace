import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getCreateActorFromRequest } from "@/lib/create-platform/session";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { assertSafeUpload, UploadSecurityError } from "@/lib/upload-security";
import { brandedEmailHtml } from "@/lib/email-template";
import { sendEmail } from "@/lib/email-from";
import {
  buildSignedPdf,
  getSignDocument,
  listSignDocuments,
  putSignAsset,
  readPageSizes,
  readSignAsset,
  removeSignAsset,
  duplicateSignPlacement,
  signAssetPrefix,
  signToken,
  prepareSignMark,
  SIGN_SOURCE_MAX_BYTES,
} from "@/lib/create-platform/sign-documents";
import {
  CLIENT_STORAGE_FULL_CODE,
  isClientStorageFullError,
  releaseClientStorageReservation,
  reserveClientStorage,
} from "@/lib/client-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");

/**
 * Sign a Doc.
 *
 * Uploads come in as form data because a contract is a file, not a string.
 * Everything else is JSON on the same route, which keeps one permission check,
 * one ownership check and one place to read when something goes wrong.
 */

function text(value: unknown, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * A position or size as a percentage of the page.
 *
 * An absent field has to fall back, and absence is easy to mistake for zero:
 * Number(null) and Number("") are both 0, which is finite, so a missing x, y
 * or width used to pass the check and be used as a real value. A signature
 * added without coordinates landed at the top-left corner clamped to the
 * minimum width, which looked like it had vanished.
 */
function percent(value: unknown, fallback: number, min = -20, max = 120) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string" && value.trim() === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number * 1000) / 1000));
}

async function actorOr401(req: NextRequest) {
  const actor = await getCreateActorFromRequest(req);
  if (!actor) return { error: NextResponse.json({ error: "Sign in to use Create." }, { status: 401 }) } as const;
  if (actor.accessLocked) return { error: NextResponse.json({ error: "Create is not available on this account yet." }, { status: 403 }) } as const;
  return { actor } as const;
}

export async function GET(req: NextRequest) {
  const { actor, error } = await actorOr401(req);
  if (error) return error;

  const id = text(req.nextUrl.searchParams.get("id"), 60);
  if (id) {
    if (!UUID.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
    const found = await getSignDocument(actor, id);
    if (!found) return NextResponse.json({ error: "Not found." }, { status: 404 });
    return NextResponse.json({ document: found.document });
  }

  return NextResponse.json({ documents: await listSignDocuments(actor) });
}

export async function POST(req: NextRequest) {
  const { actor, error } = await actorOr401(req);
  if (error) return error;

  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "The upload could not be read." }, { status: 400 });
    const action = text(form.get("action"), 40) || "create";
    if (action === "create") return createDocument(actor, form);
    if (action === "mark") return uploadMark(actor, form);
    return NextResponse.json({ error: "Unsupported upload." }, { status: 400 });
  }

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const action = text((body as Record<string, unknown>).action, 40);
  const id = text((body as Record<string, unknown>).id, 60);
  if (!UUID.test(id)) return NextResponse.json({ error: "Choose a document." }, { status: 400 });
  const found = await getSignDocument(actor, id);
  if (!found) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const data = body as Record<string, any>;

  if (action === "rename") {
    const title = text(data.title, 160) || "Untitled document";
    await glashQuery(`update public.create_sign_documents set title = $2 where id = $1::uuid`, [id, title]);
    return refreshed(actor, id);
  }

  // Every drag lands here. It is idempotent by placement ID and writes one
  // evolving row rather than a new one, so an interrupted session comes back
  // exactly where it was left rather than with a duplicate signature.
  if (action === "place") {
    const placements: any[] = Array.isArray(data.placements) ? data.placements.slice(0, 200) : [];
    for (const placement of placements) {
      const placementId = text(placement.id, 60);
      if (!UUID.test(placementId)) continue;
      await glashQuery(
        `update public.create_sign_placements
            set page_number = greatest(1, least($3::int, $7::int)),
                x = $4, y = $5, width = $6,
                height = $8, rotation = $9
          where id = $2::uuid and document_id = $1::uuid`,
        [
          id,
          placementId,
          Math.trunc(Number(placement.page) || 1),
          percent(placement.x, 55),
          percent(placement.y, 70),
          percent(placement.width, 22, 2, 100),
          found.document.pageCount,
          placement.height === null || placement.height === undefined ? null : percent(placement.height, 6, 1, 100),
          Math.max(-180, Math.min(180, Number(placement.rotation) || 0)),
        ],
      );
    }
    return refreshed(actor, id);
  }

  if (action === "add_text") {
    const kind = data.kind === "date" ? "date" : "text";
    const value = kind === "date"
      ? text(data.value, 60) || new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
      : text(data.value, 300);
    if (!value) return NextResponse.json({ error: "Type what should appear on the document." }, { status: 400 });
    await glashQuery(
      `insert into public.create_sign_placements
         (document_id, participant_id, kind, page_number, x, y, width, height, text_value)
       values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        UUID.test(text(data.participantId, 60)) ? text(data.participantId, 60) : null,
        kind,
        Math.max(1, Math.min(found.document.pageCount, Math.trunc(Number(data.page) || 1))),
        percent(data.x, 55),
        percent(data.y, 70),
        percent(data.width, 24, 2, 100),
        percent(data.height, 2.6, 1, 100),
        value,
      ],
    );
    return refreshed(actor, id);
  }

  if (action === "edit_text") {
    const placementId = text(data.placementId, 60);
    if (!UUID.test(placementId)) return NextResponse.json({ error: "Choose a field." }, { status: 400 });
    await glashQuery(
      `update public.create_sign_placements set text_value = $3
        where id = $2::uuid and document_id = $1::uuid and kind in ('text', 'date')`,
      [id, placementId, text(data.value, 300)],
    );
    return refreshed(actor, id);
  }

  // A copy of a signature, stamp, field or signer's placeholder, for a
  // document that needs the same mark in more than one place.
  if (action === "duplicate_placement") {
    const placementId = text(data.placementId, 60);
    if (!UUID.test(placementId)) return NextResponse.json({ error: "Choose a mark." }, { status: 400 });
    const copy = await duplicateSignPlacement({
      documentId: id, placementId, pageCount: found.document.pageCount,
      page: data.page === undefined || data.page === null ? null : Number(data.page),
    });
    if (!copy) return NextResponse.json({ error: "That mark is no longer on the document." }, { status: 404 });
    const response = await refreshed(actor, id);
    const payload = await response.json();
    return NextResponse.json({ ...payload, placementId: copy.id });
  }

  // Every signature the owner put on the document, in one go. A signature an
  // invited signer gave, and the spots waiting for one, are left alone.
  if (action === "clear_signatures") {
    const removed = await glashQuery<{ asset_path: string | null }>(
      `delete from public.create_sign_placements
        where document_id = $1::uuid and participant_id is null and kind in ('signature', 'initials')
        returning asset_path`,
      [id],
    );
    for (const path of new Set(removed.map((row) => row.asset_path))) await removeSignAsset(path);
    return refreshed(actor, id);
  }

  if (action === "remove_placement") {
    const placementId = text(data.placementId, 60);
    if (!UUID.test(placementId)) return NextResponse.json({ error: "Choose a mark." }, { status: 400 });
    const removed = await glashMaybeOne<{ asset_path: string | null }>(
      `delete from public.create_sign_placements where id = $2::uuid and document_id = $1::uuid returning asset_path`,
      [id, placementId],
    );
    await removeSignAsset(removed?.asset_path);
    return refreshed(actor, id);
  }

  // An invitation is a participant plus a placeholder on the page, so the
  // person opening the link is shown exactly where they are expected to sign
  // rather than being left to guess.
  if (action === "invite") {
    const email = text(data.email, 320).toLowerCase();
    const name = text(data.name, 120);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });

    const token = signToken();
    const participant = await glashMaybeOne<{ id: string }>(
      `insert into public.create_sign_participants (document_id, role, name, email, token, status, message, invited_at)
       values ($1::uuid, 'invitee', $2, $3, $4, 'pending', $5, now())
       returning id::text`,
      [id, name || null, email, token, text(data.message, 500) || null],
    );
    if (!participant) return NextResponse.json({ error: "The invitation could not be created." }, { status: 500 });

    await glashQuery(
      `insert into public.create_sign_placements
         (document_id, participant_id, kind, page_number, x, y, width, is_placeholder)
       values ($1::uuid, $2::uuid, 'signature', $3, $4, $5, $6, true)`,
      [
        id,
        participant.id,
        Math.max(1, Math.min(found.document.pageCount, Math.trunc(Number(data.page) || found.document.pageCount))),
        percent(data.x, 20),
        percent(data.y, 72),
        percent(data.width, 22, 2, 100),
      ],
    );
    await glashQuery(
      `update public.create_sign_documents set status = 'awaiting_signatures' where id = $1::uuid and status = 'draft'`,
      [id],
    );

    const link = `${SITE_URL}/sign-doc/${token}`;
    const greeting = name ? `Hello ${name},` : "Hello,";
    await sendEmail({
      to: email,
      subject: `${actor.name || "A colleague"} has asked you to sign ${found.document.title}`,
      html: brandedEmailHtml(
        `<p>${greeting}</p>
         <p>${escapeHtml(actor.name || "Someone")}${actor.organization ? ` at ${escapeHtml(actor.organization)}` : ""} has asked you to sign <strong>${escapeHtml(found.document.title)}</strong>.</p>
         ${text(data.message, 500) ? `<p style="padding:12px 14px;background:#f4f6fb;border-radius:10px;">${escapeHtml(text(data.message, 500))}</p>` : ""}
         <p>Opening the link shows you the document and the place your signature belongs. You can draw it, type it, or upload one you already have. Nothing is shared until you sign.</p>
         <p><a href="${link}" style="display:inline-block;background:#0A4FE8;color:#ffffff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600;">Open and sign</a></p>
         <p style="color:#64748b;font-size:13px;">This link is personal to you. Please do not forward it.</p>`,
        { preheader: `Signature requested on ${found.document.title}`, eyebrow: "Signature request" },
      ),
      text: `${greeting}\n\n${actor.name || "Someone"} has asked you to sign ${found.document.title}.\n\nOpen and sign: ${link}\n\nThis link is personal to you.`,
      replyTo: actor.email || undefined,
    }).catch(() => undefined);

    return refreshed(actor, id);
  }

  if (action === "revoke_invite") {
    const participantId = text(data.participantId, 60);
    if (!UUID.test(participantId)) return NextResponse.json({ error: "Choose a signer." }, { status: 400 });
    // Their placeholder goes with them. A signature they already gave stays:
    // it was given, and removing the record of it would be rewriting history.
    const removed = await glashQuery<{ asset_path: string | null }>(
      `delete from public.create_sign_placements
        where document_id = $1::uuid and participant_id = $2::uuid and is_placeholder = true
        returning asset_path`,
      [id, participantId],
    );
    for (const row of removed) await removeSignAsset(row.asset_path);
    await glashQuery(
      `delete from public.create_sign_participants
        where id = $2::uuid and document_id = $1::uuid and role = 'invitee' and status <> 'signed'`,
      [id, participantId],
    );
    return refreshed(actor, id);
  }

  if (action === "finalise") {
    return finalise(actor, id);
  }

  if (action === "share") {
    const enabled = data.enabled !== false;
    const row = await glashMaybeOne<{ share_token: string | null }>(
      `select share_token from public.create_sign_documents where id = $1::uuid`,
      [id],
    );
    const token = row?.share_token || signToken();
    await glashQuery(
      `update public.create_sign_documents set share_token = $2, share_enabled = $3 where id = $1::uuid`,
      [id, token, enabled],
    );
    return refreshed(actor, id);
  }

  if (action === "delete") {
    await glashQuery(
      `update public.create_sign_documents set deleted_at = now() where id = $3::uuid and owner_kind = $1 and owner_id = $2`,
      [actor.kind, actor.id, id],
    );
    return NextResponse.json({ ok: true, documents: await listSignDocuments(actor) });
  }

  return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] || character
  ));
}

async function refreshed(actor: Awaited<ReturnType<typeof getCreateActorFromRequest>>, id: string) {
  const found = await getSignDocument(actor!, id);
  return NextResponse.json({ ok: true, document: found?.document || null });
}

async function createDocument(actor: NonNullable<Awaited<ReturnType<typeof getCreateActorFromRequest>>>, form: FormData) {
  const file = form.get("file");
  if (!(file instanceof Blob)) return NextResponse.json({ error: "Choose a PDF or an image to sign." }, { status: 400 });

  let reservationId: string | null = null;
  let uploadedPath: string | null = null;
  try {
    const safe = await assertSafeUpload(file, {
      allow: ["pdf", "image"],
      maxBytes: SIGN_SOURCE_MAX_BYTES,
      // A scan of a contract is the whole point, so it keeps its resolution.
      imageMaxDimension: 4000,
    });
    if (actor.kind === "client") reservationId = await reserveClientStorage(actor.id, safe.buffer.byteLength, 0);

    const kind = safe.kind === "pdf" ? "pdf" : "image";
    const pageSizes = await readPageSizes({
      kind,
      bytes: safe.buffer,
      width: (safe as { width?: number }).width,
      height: (safe as { height?: number }).height,
    });

    const documentId = crypto.randomUUID();
    uploadedPath = `${signAssetPrefix(actor)}/${documentId}/source-${crypto.randomUUID()}.${safe.ext}`;
    await putSignAsset(uploadedPath, safe.buffer, safe.contentType);

    const title = (text(form.get("title"), 160)
      || text((file as File).name, 160).replace(/\.[a-z0-9]+$/i, "")
      || "Untitled document");

    await glashQuery(
      `insert into public.create_sign_documents
         (id, owner_kind, owner_id, actor_email, title, source_kind, source_path, source_name, source_bytes, page_count, page_sizes)
       values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      [
        documentId, actor.kind, actor.id, actor.email || null, title, kind, uploadedPath,
        text((file as File).name, 200) || `document.${safe.ext}`,
        safe.buffer.byteLength, pageSizes.length, JSON.stringify(pageSizes),
      ],
    );
    // The owner is a participant like any other, so their own signature is
    // placed and recorded by exactly the same code that handles a guest's.
    await glashQuery(
      `insert into public.create_sign_participants (document_id, role, name, email, status)
       values ($1::uuid, 'owner', $2, $3, 'pending')`,
      [documentId, actor.name || null, actor.email || null],
    );

    const found = await getSignDocument(actor, documentId);
    return NextResponse.json({ ok: true, document: found?.document || null }, { status: 201 });
  } catch (uploadError) {
    if (uploadedPath) await removeSignAsset(uploadedPath);
    return uploadFailure(uploadError);
  } finally {
    await releaseClientStorageReservation(reservationId).catch(() => undefined);
  }
}

async function uploadMark(actor: NonNullable<Awaited<ReturnType<typeof getCreateActorFromRequest>>>, form: FormData) {
  const id = text(form.get("id"), 60);
  if (!UUID.test(id)) return NextResponse.json({ error: "Choose a document." }, { status: 400 });
  const found = await getSignDocument(actor, id);
  if (!found) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const file = form.get("file");
  if (!(file instanceof Blob)) return NextResponse.json({ error: "Choose an image." }, { status: 400 });
  const kind = ["signature", "stamp", "initials"].includes(text(form.get("kind"), 20)) ? text(form.get("kind"), 20) : "signature";
  const placementId = text(form.get("placementId"), 60);

  let reservationId: string | null = null;
  let uploadedPath: string | null = null;
  try {
    const safe = await prepareSignMark(file);
    if (actor.kind === "client") reservationId = await reserveClientStorage(actor.id, safe.buffer.byteLength, 0);
    uploadedPath = `${signAssetPrefix(actor)}/${id}/${kind}-${crypto.randomUUID()}.${safe.ext}`;
    await putSignAsset(uploadedPath, safe.buffer, safe.contentType);
    const assetName = text((file as File).name, 200) || `${kind}.${safe.ext}`;

    // Filling an existing placeholder keeps the position the owner chose, so a
    // signer lands on the line rather than wherever the upload button was.
    if (UUID.test(placementId)) {
      // The old file is read before the row is changed, because afterwards the
      // row no longer knows what it used to point at and the bytes would be
      // left behind in storage for ever.
      const previous = await glashMaybeOne<{ asset_path: string | null }>(
        `select asset_path from public.create_sign_placements where id = $2::uuid and document_id = $1::uuid`,
        [id, placementId],
      );
      await glashQuery(
        `update public.create_sign_placements
            set asset_path = $3, asset_name = $4, asset_bytes = $5, is_placeholder = false
          where id = $2::uuid and document_id = $1::uuid`,
        [id, placementId, uploadedPath, assetName, safe.buffer.byteLength],
      );
      if (previous?.asset_path && previous.asset_path !== uploadedPath) await removeSignAsset(previous.asset_path);
    } else {
      await glashQuery(
        `insert into public.create_sign_placements
           (document_id, kind, page_number, x, y, width, asset_path, asset_name, asset_bytes)
         values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id, kind,
          Math.max(1, Math.min(found.document.pageCount, Math.trunc(Number(form.get("page")) || 1))),
          percent(form.get("x"), kind === "stamp" ? 62 : 20),
          percent(form.get("y"), kind === "stamp" ? 66 : 72),
          percent(form.get("width"), kind === "stamp" ? 18 : 24, 2, 100),
          uploadedPath, assetName, safe.buffer.byteLength,
        ],
      );
    }

    const refreshedDocument = await getSignDocument(actor, id);
    return NextResponse.json({ ok: true, document: refreshedDocument?.document || null }, { status: 201 });
  } catch (markError) {
    if (uploadedPath) await removeSignAsset(uploadedPath);
    return uploadFailure(markError);
  } finally {
    await releaseClientStorageReservation(reservationId).catch(() => undefined);
  }
}

function uploadFailure(error: unknown) {
  if (error instanceof UploadSecurityError) {
    return NextResponse.json({ error: error.message }, { status: (error as { status?: number }).status || 400 });
  }
  if (isClientStorageFullError(error)) {
    return NextResponse.json({ error: "Your Create storage is full.", code: CLIENT_STORAGE_FULL_CODE }, { status: 409 });
  }
  return NextResponse.json({ error: error instanceof Error ? error.message : "The file could not be saved." }, { status: 500 });
}

/**
 * Draws every mark onto the original and keeps the result.
 *
 * The signed copy is a new file rather than an overwrite: the document as it
 * arrived stays untouched, which is what makes a disagreement about what was
 * signed answerable later.
 */
async function finalise(actor: NonNullable<Awaited<ReturnType<typeof getCreateActorFromRequest>>>, id: string) {
  const found = await getSignDocument(actor, id);
  if (!found) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const rows = await glashQuery<any>(
    `select kind, page_number, x, y, width, height, rotation, asset_path, text_value, is_placeholder
       from public.create_sign_placements
      where document_id = $1::uuid and is_placeholder = false
      order by page_number, created_at`,
    [id],
  );
  if (!rows.length) return NextResponse.json({ error: "Add a signature or a stamp before you finish." }, { status: 400 });

  let reservationId: string | null = null;
  let uploadedPath: string | null = null;
  try {
    const sourceBytes = await readSignAsset(found.row.source_path);
    const marks = [] as Parameters<typeof buildSignedPdf>[0]["marks"];
    for (const row of rows) {
      marks.push({
        kind: row.kind,
        page: Number(row.page_number || 1),
        x: Number(row.x),
        y: Number(row.y),
        width: Number(row.width),
        height: row.height === null ? null : Number(row.height),
        rotation: Number(row.rotation || 0),
        bytes: row.asset_path ? await readSignAsset(row.asset_path).catch(() => null) : null,
        text: row.text_value,
      });
    }

    const signed = await buildSignedPdf({
      sourceKind: found.document.sourceKind,
      sourceBytes,
      pageSizes: found.document.pageSizes,
      marks,
    });

    if (actor.kind === "client") reservationId = await reserveClientStorage(actor.id, signed.byteLength, 0);
    uploadedPath = `${signAssetPrefix(actor)}/${id}/signed-${crypto.randomUUID()}.pdf`;
    await putSignAsset(uploadedPath, signed, "application/pdf");

    const previous = found.row.signed_path;
    const signedName = `${found.document.title.replace(/[^\w\s.-]+/g, "").trim() || "document"} (signed).pdf`;
    await glashQuery(
      `update public.create_sign_documents
          set signed_path = $2, signed_name = $3, signed_bytes = $4, signed_at = now(), status = 'completed'
        where id = $1::uuid`,
      [id, uploadedPath, signedName, signed.byteLength],
    );
    await removeSignAsset(previous);

    const refreshedDocument = await getSignDocument(actor, id);
    return NextResponse.json({ ok: true, document: refreshedDocument?.document || null });
  } catch (signError) {
    if (uploadedPath) await removeSignAsset(uploadedPath);
    return uploadFailure(signError);
  } finally {
    await releaseClientStorageReservation(reservationId).catch(() => undefined);
  }
}
