import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { UploadSecurityError } from "@/lib/upload-security";
import { brandedEmailHtml } from "@/lib/email-template";
import { sendEmail } from "@/lib/email-from";
import { createPrivateAssetPrefix } from "@/lib/create-platform/letterheads";
import { putSignAsset, removeSignAsset, prepareSignMark, duplicateSignPlacement } from "@/lib/create-platform/sign-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The invited signer's side of Sign a Doc.
 *
 * Someone outside CDS Space opens a link and signs one document. The token is
 * their only authority, so everything here is scoped by it: it resolves to one
 * participant on one document, it can touch only the marks that belong to that
 * participant, and it never reveals the document's owner, their workspace, or
 * any other signer's contact details.
 */

const TOKEN = /^[A-Za-z0-9_-]{24,120}$/;

type Resolved = {
  participantId: string;
  participantName: string | null;
  participantStatus: string;
  message: string | null;
  documentId: string;
  title: string;
  sourceKind: "pdf" | "image";
  sourcePath: string;
  pageCount: number;
  pageSizes: Array<{ width: number; height: number }>;
  ownerKind: string;
  ownerId: string;
  ownerName: string | null;
  ownerEmail: string | null;
  documentStatus: string;
};

async function resolve(token: string): Promise<Resolved | null> {
  if (!TOKEN.test(token)) return null;
  const row = await glashMaybeOne<any>(
    `select participant.id::text as participant_id, participant.name as participant_name,
            participant.status as participant_status, participant.message,
            document.id::text as document_id, document.title, document.source_kind, document.source_path,
            document.page_count, document.page_sizes, document.owner_kind, document.owner_id, document.status as document_status,
            owner.name as owner_name, owner.email as owner_email
       from public.create_sign_participants participant
       join public.create_sign_documents document on document.id = participant.document_id
       left join public.create_sign_participants owner
              on owner.document_id = document.id and owner.role = 'owner'
      where participant.token = $1 and participant.role = 'invitee' and document.deleted_at is null`,
    [token],
  );
  if (!row) return null;
  return {
    participantId: row.participant_id,
    participantName: row.participant_name,
    participantStatus: row.participant_status,
    message: row.message,
    documentId: row.document_id,
    title: row.title,
    sourceKind: row.source_kind,
    sourcePath: row.source_path,
    pageCount: Number(row.page_count || 1),
    pageSizes: Array.isArray(row.page_sizes) ? row.page_sizes : [],
    ownerKind: row.owner_kind,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    ownerEmail: row.owner_email,
    documentStatus: row.document_status,
  };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const found = await resolve(token);
  if (!found) return NextResponse.json({ error: "This signing link is no longer valid." }, { status: 404 });

  // Opening it is worth recording: the sender can see the request arrived
  // without having to ask.
  if (found.participantStatus === "pending") {
    await glashQuery(
      `update public.create_sign_participants set status = 'opened', opened_at = now() where id = $1::uuid and status = 'pending'`,
      [found.participantId],
    ).catch(() => undefined);
  }

  const placements = await glashQuery<any>(
    `select id::text, kind, page_number, x, y, width, height, rotation, participant_id::text,
            (asset_path is not null) as has_asset, text_value, is_placeholder, updated_at::text
       from public.create_sign_placements
      where document_id = $1::uuid
      order by page_number, created_at`,
    [found.documentId],
  );

  return NextResponse.json({
    document: {
      title: found.title,
      sourceKind: found.sourceKind,
      pageCount: found.pageCount,
      pageSizes: found.pageSizes,
      sourceUrl: `/api/sign-doc/${encodeURIComponent(token)}/asset`,
      status: found.documentStatus,
      requestedBy: found.ownerName || "CDS Space",
      message: found.message,
    },
    signer: {
      name: found.participantName,
      status: found.participantStatus,
    },
    // Someone else's mark is shown so the page reads as the document it is,
    // but only as an image the page already contains, never as a file they can
    // lift: the asset URL is given for their own marks alone.
    placements: placements.map((placement) => ({
      id: placement.id,
      kind: placement.kind,
      page: Number(placement.page_number || 1),
      x: Number(placement.x),
      y: Number(placement.y),
      width: Number(placement.width),
      height: placement.height === null ? null : Number(placement.height),
      rotation: Number(placement.rotation || 0),
      mine: placement.participant_id === found.participantId,
      isPlaceholder: placement.is_placeholder === true,
      textValue: placement.text_value,
      assetUrl: placement.has_asset && placement.participant_id === found.participantId
        ? `/api/sign-doc/${encodeURIComponent(token)}/asset?placement=${encodeURIComponent(placement.id)}&v=${encodeURIComponent(placement.updated_at || "")}`
        : null,
    })),
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const found = await resolve(token);
  if (!found) return NextResponse.json({ error: "This signing link is no longer valid." }, { status: 404 });
  if (found.participantStatus === "signed") {
    return NextResponse.json({ error: "You have already signed this document." }, { status: 409 });
  }

  const contentType = req.headers.get("content-type") || "";

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "The upload could not be read." }, { status: 400 });
    const file = form.get("file");
    if (!(file instanceof Blob)) return NextResponse.json({ error: "Add your signature first." }, { status: 400 });

    let uploadedPath: string | null = null;
    try {
      const safe = await prepareSignMark(file);
      // Stored in the document owner's workspace, because that is whose
      // document it is and whose storage the signed copy is built from.
      const prefix = createPrivateAssetPrefix({ kind: found.ownerKind as "client" | "team" | "admin", id: found.ownerId });
      uploadedPath = `${prefix}/sign-a-doc/${found.documentId}/signature-${crypto.randomUUID()}.${safe.ext}`;
      await putSignAsset(uploadedPath, safe.buffer, safe.contentType);

      // Every signature spot that is theirs (the sender's placeholders, and
      // any copies they made) takes the new image where it already sits. With
      // none, the signature is added at the position they chose on the page.
      // Nothing is final yet: they can still move or copy it, then finish.
      const theirs = await glashQuery<{ id: string; asset_path: string | null }>(
        `select id::text, asset_path from public.create_sign_placements
          where document_id = $1::uuid and participant_id = $2::uuid and kind = 'signature'`,
        [found.documentId, found.participantId],
      );

      if (theirs.length) {
        await glashQuery(
          `update public.create_sign_placements
              set asset_path = $3, asset_name = $4, asset_bytes = $5, is_placeholder = false, updated_at = now()
            where document_id = $1::uuid and participant_id = $2::uuid and kind = 'signature'`,
          [found.documentId, found.participantId, uploadedPath, `signature.${safe.ext}`, safe.buffer.byteLength],
        );
        for (const old of new Set(theirs.map((row) => row.asset_path).filter((path): path is string => Boolean(path) && path !== uploadedPath))) {
          await removeSignAsset(old);
        }
      } else {
        await glashQuery(
          `insert into public.create_sign_placements
             (document_id, participant_id, kind, page_number, x, y, width, asset_path, asset_name, asset_bytes)
           values ($1::uuid, $2::uuid, 'signature', $3, $4, $5, $6, $7, $8, $9)`,
          [
            found.documentId, found.participantId,
            Math.max(1, Math.min(found.pageCount, Math.trunc(Number(form.get("page")) || found.pageCount))),
            Number(form.get("x")) || 20, Number(form.get("y")) || 72, Number(form.get("width")) || 22,
            uploadedPath, `signature.${safe.ext}`, safe.buffer.byteLength,
          ],
        );
      }

      const signerName = String(form.get("name") || "").trim().slice(0, 120);
      if (signerName) {
        await glashQuery(`update public.create_sign_participants set name = $2 where id = $1::uuid`, [found.participantId, signerName]);
      }
      return NextResponse.json({ ok: true, status: "placed" });
    } catch (error) {
      if (uploadedPath) await removeSignAsset(uploadedPath);
      if (error instanceof UploadSecurityError) {
        return NextResponse.json({ error: error.message }, { status: (error as { status?: number }).status || 400 });
      }
      return NextResponse.json({ error: error instanceof Error ? error.message : "Your signature could not be saved." }, { status: 500 });
    }
  }

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const action = String((body as Record<string, unknown>).action || "");
  const data = body as Record<string, any>;

  // Moving their own mark before they commit to it. Scoped to their
  // participant row, so the link cannot be used to move anybody else's.
  if (action === "place") {
    const placementId = String((body as Record<string, any>).placementId || "");
    await glashQuery(
      `update public.create_sign_placements
          set page_number = greatest(1, least($3::int, $6::int)), x = $4, y = $5, width = $7
        where id = $2::uuid and document_id = $1::uuid and participant_id = $8::uuid`,
      [
        found.documentId, placementId,
        Math.trunc(Number((body as Record<string, any>).page) || 1),
        Number((body as Record<string, any>).x) || 20,
        Number((body as Record<string, any>).y) || 72,
        found.pageCount,
        Number((body as Record<string, any>).width) || 22,
        found.participantId,
      ],
    ).catch(() => undefined);
    return NextResponse.json({ ok: true });
  }

  // A copy of their own signature for another spot on the document.
  if (action === "duplicate") {
    const copy = await duplicateSignPlacement({
      documentId: found.documentId,
      placementId: String(data.placementId || ""),
      pageCount: found.pageCount,
      page: data.page === undefined || data.page === null ? null : Number(data.page),
      participantId: found.participantId,
    }).catch(() => null);
    if (!copy) return NextResponse.json({ error: "That signature could not be copied." }, { status: 404 });
    return NextResponse.json({ ok: true, placementId: copy.id });
  }

  // Taking away one of their own copies. The sender's spots stay, so a
  // signer cannot remove the place they were asked to sign.
  if (action === "remove") {
    const removed = await glashMaybeOne<{ asset_path: string | null }>(
      `delete from public.create_sign_placements
        where id = $2::uuid and document_id = $1::uuid and participant_id = $3::uuid
          and (select count(*) from public.create_sign_placements
                where document_id = $1::uuid and participant_id = $3::uuid) > 1
        returning asset_path`,
      [found.documentId, String(data.placementId || ""), found.participantId],
    ).catch(() => null);
    if (!removed) return NextResponse.json({ error: "Your last signature stays on the page. Move it instead." }, { status: 409 });
    await removeSignAsset(removed.asset_path);
    return NextResponse.json({ ok: true });
  }

  /**
   * Clearing the signature out of a spot without destroying the spot itself.
   *
   * The last signature cannot be deleted, because the sender asked for one and
   * an empty document is not an answer. A signer who drew the wrong thing still
   * needs a way back, so the image is removed and the placeholder stays for
   * them to sign again.
   */
  if (action === "clear") {
    const placementId = String(data.placementId || "");
    // Read the file first: after the update the row no longer knows what it
    // pointed at, and the bytes would sit in storage for ever.
    const previous = await glashMaybeOne<{ asset_path: string | null }>(
      `select asset_path from public.create_sign_placements
        where id = $2::uuid and document_id = $1::uuid and participant_id = $3::uuid`,
      [found.documentId, placementId, found.participantId],
    ).catch(() => null);
    if (!previous) return NextResponse.json({ error: "That signature is not yours to clear." }, { status: 404 });
    await glashQuery(
      `update public.create_sign_placements
          set asset_path = null, asset_name = null, asset_bytes = 0, is_placeholder = true, updated_at = now()
        where id = $2::uuid and document_id = $1::uuid and participant_id = $3::uuid`,
      [found.documentId, placementId, found.participantId],
    );
    if (previous.asset_path) await removeSignAsset(previous.asset_path);
    return NextResponse.json({ ok: true });
  }

  // Signing is a deliberate last step, after every copy sits where it should.
  if (action === "finish") {
    const ready = await glashMaybeOne<{ total: number; empty: number }>(
      `select count(*)::int as total, count(*) filter (where asset_path is null)::int as empty
         from public.create_sign_placements
        where document_id = $1::uuid and participant_id = $2::uuid and kind = 'signature'`,
      [found.documentId, found.participantId],
    );
    if (!ready?.total) return NextResponse.json({ error: "Add your signature first." }, { status: 400 });
    if (ready.empty) return NextResponse.json({ error: "Sign every highlighted spot before you finish." }, { status: 400 });
    const signerName = String(data.name || "").trim().slice(0, 120) || found.participantName;
    await glashQuery(
      `update public.create_sign_participants
          set status = 'signed', signed_at = now(), name = coalesce($2, name)
        where id = $1::uuid`,
      [found.participantId, signerName],
    );
    await notifyOwner(found, `${signerName || "Your signer"} has signed ${found.title}.`, "Signed");
    return NextResponse.json({ ok: true, status: "signed" });
  }

  if (action === "decline") {
    const reason = String((body as Record<string, any>).reason || "").trim().slice(0, 500);
    await glashQuery(
      `update public.create_sign_participants set status = 'declined', declined_reason = $2 where id = $1::uuid`,
      [found.participantId, reason || null],
    );
    await notifyOwner(found, `${found.participantName || "Your signer"} has declined to sign ${found.title}.${reason ? ` They said: ${reason}` : ""}`, "Declined");
    return NextResponse.json({ ok: true, status: "declined" });
  }

  return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
}

async function notifyOwner(found: Resolved, line: string, eyebrow: string) {
  if (!found.ownerEmail) return;
  await sendEmail({
    to: found.ownerEmail,
    subject: `${eyebrow}: ${found.title}`,
    html: brandedEmailHtml(
      `<p>${line}</p><p>Open Sign a Doc in CREATE to see the document and finish it.</p>`,
      { preheader: line, eyebrow },
    ),
    text: line,
  }).catch(() => undefined);
}
