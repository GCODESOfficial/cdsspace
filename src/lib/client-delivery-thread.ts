import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { clearApprovals } from "@/lib/delivery-approvals";
import { notifySuperAdmin } from "@/lib/notify-admin";
import { openNextVersion } from "@/lib/client-delivery-folders";

/**
 * The conversation on one delivery: every version that was sent, the files in
 * each, and what the client, the admins and the team said about it. A client
 * can comment, approve, or ask for changes; asking for changes reopens the
 * work for the team and starts the next version, while the client keeps
 * seeing the version they reviewed until the new one is sent.
 */

export type ThreadComment = {
  id: string;
  version: number;
  author_kind: "client" | "admin" | "team";
  author_name: string;
  kind: "comment" | "approval" | "revision_request";
  body: string;
  file_id: string | null;
  created_at: string;
};

export type ThreadFile = { id: string; file_name: string; relative_path: string; mime_type: string | null; file_kind: string; version: number; url: string };

export async function getDeliveryThread(deliveryId: string, audience: "client" | "staff") {
  const delivery = await glashMaybeOne<{
    id: string; title: string; description: string | null; status: string; current_version: number; published_version: number;
    public_token: string; revision_note: string | null; folder_id: string | null; folder_title: string | null; client_user_id: string | null;
  }>(
    `select d.id, d.title, d.description, d.status, d.current_version, d.published_version, d.public_token::text,
            d.revision_note, d.folder_id, f.title folder_title, d.client_user_id
       from public.client_deliveries d
       left join public.client_delivery_folders f on f.id = d.folder_id
      where d.id = $1`,
    [deliveryId],
  );
  if (!delivery) return null;
  // A client sees the versions released to them; staff also see the one in progress.
  const visibleUpTo = audience === "staff" ? delivery.current_version : Math.max(delivery.published_version, delivery.status === "awaiting_account" ? delivery.current_version : 0);
  const [versions, files, comments] = await Promise.all([
    glashQuery<{ version: number; note: string | null; created_by: string | null; created_at: string }>(
      `select version, note, created_by, created_at from public.client_delivery_versions where delivery_id = $1 and version <= $2 order by version`,
      [deliveryId, visibleUpTo],
    ),
    glashQuery<Omit<ThreadFile, "url">>(
      `select id, file_name, coalesce(nullif(relative_path, ''), file_name) relative_path, mime_type, file_kind, version
         from public.client_delivery_files where delivery_id = $1 and version <= $2 order by version, position, created_at`,
      [deliveryId, visibleUpTo],
    ),
    glashQuery<ThreadComment>(
      `select id, version, author_kind, author_name, kind, body, file_id, created_at
         from public.client_delivery_comments where delivery_id = $1 order by created_at`,
      [deliveryId],
    ),
  ]);
  return {
    delivery: { ...delivery, visible_version: visibleUpTo },
    versions,
    files: files.map((file) => ({ ...file, url: `/api/delivery/${delivery.public_token}/files/${file.id}` })),
    comments,
  };
}

export class ThreadError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export async function addDeliveryComment(input: {
  deliveryId: string;
  author: { kind: "client" | "admin" | "team"; id: string; name: string };
  kind: "comment" | "approval" | "revision_request";
  body: string;
  fileId?: string | null;
  /** Only the client's side can approve or ask for changes. */
  canReview: boolean;
}) {
  const body = String(input.body || "").replace(/\r\n/g, "\n").trim().slice(0, 4000);
  if (input.kind !== "approval" && !body) throw new ThreadError(input.kind === "revision_request" ? "Say what you would like changed." : "Write a comment first.");
  if (input.kind !== "comment" && !input.canReview) throw new ThreadError("Only the client can approve or ask for changes.", 403);

  const delivery = await glashMaybeOne<{ id: string; title: string; status: string; published_version: number; current_version: number; client_user_id: string | null; assigned_team_lead_id: string | null }>(
    `select id, title, status, published_version, current_version, client_user_id, assigned_team_lead_id from public.client_deliveries where id = $1`,
    [input.deliveryId],
  );
  if (!delivery) throw new ThreadError("This delivery no longer exists.", 404);
  if (input.kind === "revision_request" && delivery.status === "revision_requested") {
    throw new ThreadError("Changes have already been requested; the team is working on the next version.", 409);
  }
  if (input.fileId) {
    const file = await glashMaybeOne(`select 1 from public.client_delivery_files where id = $1 and delivery_id = $2`, [input.fileId, delivery.id]);
    if (!file) throw new ThreadError("That file is not part of this delivery.");
  }

  const comment = await glashMaybeOne<ThreadComment>(
    `insert into public.client_delivery_comments (delivery_id, version, author_kind, author_id, author_name, kind, body, file_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id, version, author_kind, author_name, kind, body, file_id, created_at`,
    [delivery.id, Math.max(delivery.published_version, 1), input.author.kind, input.author.id, input.author.name.slice(0, 160), input.kind, body, input.fileId || null],
  );

  if (input.kind === "revision_request") {
    // The work goes back to the team as the next version; the client keeps
    // the version they reviewed until the new one is sent.
    await openNextVersion(delivery.id, `Changes requested: ${body.slice(0, 900)}`, input.author.name);
    await glashQuery(
      `update public.client_deliveries set status = 'revision_requested', revision_note = $2, updated_at = now() where id = $1`,
      [delivery.id, body.slice(0, 2000)],
    );
    // The approvals belonged to the version that was reviewed, so the next one
    // is checked afresh rather than inheriting a quorum nobody gave it.
    await clearApprovals(delivery.id);
  }

  // Tell the other side.
  const verb = input.kind === "approval" ? "approved" : input.kind === "revision_request" ? "asked for changes to" : "commented on";
  if (input.author.kind === "client") {
    await notifySuperAdmin({
      type: "status_change",
      title: input.kind === "revision_request" ? "Client requested changes" : input.kind === "approval" ? "Client approved a delivery" : "New client comment",
      message: `${input.author.name} ${verb} ${delivery.title}.`,
      link: "/admin/clients/deliveries",
    });
    if (delivery.assigned_team_lead_id && input.kind !== "approval") {
      await glashQuery(
        `insert into public.team_notifications (recipient_id, kind, title, body, link, actor_is_admin)
         values ($1, 'delivery_feedback', $2, $3, '/team/deliveries', false)`,
        [delivery.assigned_team_lead_id, input.kind === "revision_request" ? "Changes requested" : "Client comment", `${delivery.title}: ${body.slice(0, 280)}`],
      ).catch(() => undefined);
    }
  } else if (delivery.client_user_id) {
    await glashQuery(
      `insert into public.notifications (user_id, type, title, message, link) values ($1, 'new_message', $2, $3, '/dashboard/deliveries')`,
      [delivery.client_user_id, `Reply on ${delivery.title}`, body.slice(0, 280)],
    ).catch(() => undefined);
  }
  return comment;
}
