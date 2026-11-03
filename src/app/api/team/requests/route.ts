/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getTeamSession } from "@/lib/team-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { notifyAdminFeatureEvent } from "@/lib/admin-feature-notifications";
import { emailRequestSubmitted } from "@/lib/team-request-email";
import {
  cleanRequestFields,
  missingForSubmit,
  requestKind,
} from "@/lib/team-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Requests, from the member's side.
 *
 * Saving is an upsert on one draft per kind, so a long justification survives
 * a refresh and reopening the form continues the same unfinished request
 * rather than starting a second one. Submitting is a separate step: nothing
 * reaches a reviewer until the member says so.
 */

const COLUMNS = `id::text, kind, subject, details, fields, status, submitted_at::text, decided_at::text,
  decided_by, decision_note, created_at::text, updated_at::text`;

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function uuid(value: unknown) {
  const candidate = String(value || "");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate) ? candidate : "";
}

export async function GET() {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const requests = await glashQuery<any>(
    `select ${COLUMNS} from public.team_requests
      where team_member_id = $1::uuid
      order by case when status = 'draft' then 0 else 1 end, coalesce(submitted_at, created_at) desc
      limit 100`,
    [session.id],
  ).catch(() => []);

  const events = await glashQuery<any>(
    `select e.id::text, e.request_id::text, e.actor_kind, e.actor_name, e.event_type, e.body, e.created_at::text
       from public.team_request_events e
       join public.team_requests r on r.id = e.request_id
      where r.team_member_id = $1::uuid
      order by e.created_at`,
    [session.id],
  ).catch(() => []);

  return NextResponse.json({ ok: true, requests, events });
}

export async function POST(req: NextRequest) {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const action = text(body.action, 40) || "save";

  if (action === "save" || action === "submit") {
    const kind = text(body.kind, 40);
    const spec = requestKind(kind);
    if (!spec) return NextResponse.json({ ok: false, error: "That is not a kind of request we take." }, { status: 400 });

    const subject = text(body.subject, 200);
    const details = text(body.details, 6000);
    const fields = cleanRequestFields(kind, body.fields);

    if (action === "submit") {
      const missing = missingForSubmit(kind, { subject, details, fields });
      if (missing.length) {
        return NextResponse.json(
          { ok: false, error: `Fill these in first: ${missing.join(", ")}.` },
          { status: 400 },
        );
      }
    }

    // One draft per member per kind. Saving again moves that draft along
    // rather than leaving a trail of half-written requests behind.
    const [row] = await glashQuery<any>(
      `insert into public.team_requests (team_member_id, kind, subject, details, fields, status, submitted_at)
       values ($1::uuid, $2, $3, $4, $5::jsonb, $6, case when $6 = 'submitted' then now() else null end)
       on conflict (team_member_id, kind) where status = 'draft'
         do update set subject = excluded.subject, details = excluded.details, fields = excluded.fields,
                       status = excluded.status, submitted_at = excluded.submitted_at, updated_at = now()
       returning ${COLUMNS}`,
      [session.id, kind, subject, details, JSON.stringify(fields), action === "submit" ? "submitted" : "draft"],
    );

    if (action === "submit" && row?.id) {
      await glashQuery(
        `insert into public.team_request_events (request_id, actor_kind, actor_name, event_type, body)
         values ($1::uuid, 'member', $2, 'submitted', $3)`,
        [row.id, session.full_name || session.email, subject],
      ).catch(() => []);

      // The member gets it in writing too: a request sent into a queue with no
      // acknowledgement feels like a request that went nowhere.
      await emailRequestSubmitted({ memberId: session.id, kind, subject }).catch(() => undefined);

      await notifyAdminFeatureEvent({
        permissionKeys: ["team_requests", "team_requests.review", "hr_compliance.manage"],
        title: `${session.full_name || session.email}: ${spec.label.toLowerCase()}`,
        body: subject,
        link: `/admin/team-requests?request=${row.id}`,
        eyebrow: "Team request",
        details: { kind, member: session.full_name || session.email },
      }).catch(() => undefined);
    }

    return NextResponse.json({ ok: true, request: row, saved_at: new Date().toISOString() });
  }

  if (action === "withdraw") {
    const id = uuid(body.id);
    if (!id) return NextResponse.json({ ok: false, error: "That request could not be found." }, { status: 404 });
    // Only a request still waiting can be taken back: a decision already made
    // is part of the record.
    const row = await glashMaybeOne<{ id: string }>(
      `update public.team_requests
          set status = 'withdrawn', updated_at = now()
        where id = $1::uuid and team_member_id = $2::uuid and status in ('draft', 'submitted', 'in_review', 'needs_info')
        returning id::text`,
      [id, session.id],
    );
    if (!row) return NextResponse.json({ ok: false, error: "That request can no longer be withdrawn." }, { status: 409 });
    await glashQuery(
      `insert into public.team_request_events (request_id, actor_kind, actor_name, event_type, body)
       values ($1::uuid, 'member', $2, 'withdrawn', $3)`,
      [id, session.full_name || session.email, text(body.reason, 400) || null],
    ).catch(() => []);
    return NextResponse.json({ ok: true });
  }

  if (action === "reply") {
    const id = uuid(body.id);
    const message = text(body.body, 2000);
    if (!id || !message) return NextResponse.json({ ok: false, error: "Type your reply first." }, { status: 400 });
    const owned = await glashMaybeOne<{ id: string }>(
      `select id::text from public.team_requests where id = $1::uuid and team_member_id = $2::uuid and status <> 'draft'`,
      [id, session.id],
    );
    if (!owned) return NextResponse.json({ ok: false, error: "That request could not be found." }, { status: 404 });
    await glashQuery(
      `insert into public.team_request_events (request_id, actor_kind, actor_name, event_type, body)
       values ($1::uuid, 'member', $2, 'comment', $3)`,
      [id, session.full_name || session.email, message],
    );
    // Answering a question puts it back in front of the reviewer.
    await glashQuery(
      `update public.team_requests set status = 'in_review', updated_at = now()
        where id = $1::uuid and status = 'needs_info'`,
      [id],
    ).catch(() => []);
    await notifyAdminFeatureEvent({
      permissionKeys: ["team_requests", "team_requests.review", "hr_compliance.manage"],
      title: `${session.full_name || session.email} replied about their request`,
      body: message.slice(0, 200),
      link: `/admin/team-requests?request=${id}`,
      eyebrow: "Team request",
    }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
}
