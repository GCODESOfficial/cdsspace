/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { notifyTeamMember } from "@/lib/notify-team";
import { logActivity } from "@/lib/activity-log";
import { requestKind } from "@/lib/team-requests";
import { emailRequestDecided, emailRequestQuestion } from "@/lib/team-request-email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The requests queue, from management's side.
 *
 * Drafts never appear here: a half-written request is the member's business
 * until they send it. A decision carries a note, and a decline requires one,
 * because being turned down without a reason is the thing that stops people
 * asking next time.
 */

const COLUMNS = `r.id::text, r.kind, r.subject, r.details, r.fields, r.status, r.submitted_at::text,
  r.decided_at::text, r.decided_by, r.decision_note, r.created_at::text, r.team_member_id::text,
  m.full_name, m.role_title, m.department, m.email`;

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function uuid(value: unknown) {
  const candidate = String(value || "");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate) ? candidate : "";
}

export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, "team_requests");
  if (denied) return denied;

  const status = text(req.nextUrl.searchParams.get("status"), 20);
  const scope = status === "settled"
    ? `r.status in ('approved', 'declined', 'withdrawn')`
    : status === "all"
      ? `r.status <> 'draft'`
      : `r.status in ('submitted', 'in_review', 'needs_info')`;

  const requests = await glashQuery<any>(
    `select ${COLUMNS}
       from public.team_requests r
       join public.team_members m on m.id = r.team_member_id
      where ${scope}
      order by coalesce(r.submitted_at, r.created_at) desc
      limit 200`,
  ).catch(() => []);

  const events = requests.length
    ? await glashQuery<any>(
        `select id::text, request_id::text, actor_kind, actor_name, event_type, body, created_at::text
           from public.team_request_events
          where request_id = any($1::uuid[])
          order by created_at`,
        [requests.map((row: any) => row.id)],
      ).catch(() => [])
    : [];

  const counts = await glashQuery<{ status: string; total: number }>(
    `select status, count(*)::int as total from public.team_requests where status <> 'draft' group by status`,
  ).catch(() => []);

  return NextResponse.json({ ok: true, requests, events, counts });
}

export async function POST(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "team_requests.review");
  if (denied || !session) return denied || NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const action = text(body.action, 30);
  const id = uuid(body.id);
  if (!id) return NextResponse.json({ ok: false, error: "That request could not be found." }, { status: 404 });

  const request = await glashMaybeOne<any>(
    `select id::text, team_member_id::text, kind, subject, status from public.team_requests where id = $1::uuid and status <> 'draft'`,
    [id],
  );
  if (!request) return NextResponse.json({ ok: false, error: "That request could not be found." }, { status: 404 });

  const actor = session.name || session.email;
  const label = requestKind(request.kind)?.label || "request";

  if (action === "open") {
    // Someone has picked it up. The member sees that it is being looked at
    // rather than sitting unread.
    await glashQuery(
      `update public.team_requests set status = 'in_review', updated_at = now()
        where id = $1::uuid and status = 'submitted'`,
      [id],
    );
    return NextResponse.json({ ok: true });
  }

  if (action === "ask") {
    const question = text(body.body, 2000);
    if (!question) return NextResponse.json({ ok: false, error: "Type your question first." }, { status: 400 });
    await glashQuery(
      `update public.team_requests set status = 'needs_info', updated_at = now() where id = $1::uuid`,
      [id],
    );
    await glashQuery(
      `insert into public.team_request_events (request_id, actor_kind, actor_name, event_type, body)
       values ($1::uuid, 'admin', $2, 'comment', $3)`,
      [id, actor, question],
    );
    await notifyTeamMember({
      recipient_id: request.team_member_id,
      kind: "team_request",
      title: `A question about your ${label.toLowerCase()}`,
      body: question.slice(0, 300),
      link: "/team/requests",
      actor_is_admin: true,
    }).catch(() => undefined);
    await emailRequestQuestion({
      memberId: request.team_member_id,
      kind: request.kind,
      subject: request.subject || label,
      question,
      askedBy: actor,
    }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  }

  if (action === "decide") {
    const outcome = text(body.outcome, 20);
    if (outcome !== "approved" && outcome !== "declined") {
      return NextResponse.json({ ok: false, error: "A decision is either approved or declined." }, { status: 400 });
    }
    const note = text(body.note, 2000);
    // A decline without a reason is the thing that stops people asking again,
    // so the reason is required rather than encouraged.
    if (outcome === "declined" && note.length < 5) {
      return NextResponse.json({ ok: false, error: "Say why it was declined. The member reads this." }, { status: 400 });
    }

    await glashQuery(
      `update public.team_requests
          set status = $2, decided_at = now(), decided_by = $3, decision_note = $4, updated_at = now()
        where id = $1::uuid`,
      [id, outcome, actor, note || null],
    );
    await glashQuery(
      `insert into public.team_request_events (request_id, actor_kind, actor_name, event_type, body, metadata)
       values ($1::uuid, 'admin', $2, 'status_changed', $3, $4::jsonb)`,
      [id, actor, note || null, JSON.stringify({ status: outcome })],
    );
    await notifyTeamMember({
      recipient_id: request.team_member_id,
      kind: "team_request",
      title: outcome === "approved" ? `Approved: ${request.subject || label}` : `Declined: ${request.subject || label}`,
      body: note.slice(0, 300) || null,
      link: "/team/requests",
      actor_is_admin: true,
    }).catch(() => undefined);
    await emailRequestDecided({
      memberId: request.team_member_id,
      kind: request.kind,
      subject: request.subject || label,
      outcome,
      note,
      decidedBy: actor,
    }).catch(() => undefined);
    await logActivity({
      action: `team_request.${outcome}`,
      page: "admin/team-requests",
      resource_type: "team_request",
      resource_id: id,
      resource_label: request.subject || label,
      metadata: { kind: request.kind },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
}
