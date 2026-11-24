/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-session";
import { hasPermission } from "@/lib/admin-permissions";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { answerPriceQuestion } from "@/lib/price-agent/answer";
import { notifyAdminFeatureEvent } from "@/lib/admin-feature-notifications";
import { logActivity } from "@/lib/activity-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Price Agent's one endpoint.
 *
 * Asking is open to anyone who can see the screen; setting a price is not.
 * The split matters: a salesperson needs an answer in the middle of a call,
 * but a number that goes out to a client is a decision, and decisions belong
 * to whoever is accountable for the margin.
 */

const MANAGE = "price_agent.manage";

async function viewer() {
  const admin = await getAdminSession();
  if (!admin) return null;
  const allowed = admin.role === "super_admin"
    || hasPermission(admin.permissions, "price_agent.use")
    || hasPermission(admin.permissions, MANAGE);
  if (!allowed) return null;
  return {
    admin,
    key: String(admin.memberId || admin.email || "admin").toLowerCase(),
    name: admin.name || admin.email,
    canManage: admin.role === "super_admin" || hasPermission(admin.permissions, MANAGE),
  };
}

export async function GET(request: Request) {
  const who = await viewer();
  if (!who) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const resource = new URL(request.url).searchParams.get("resource") || "session";

  if (resource === "requests") {
    const rows = await glashQuery<any>(
      `select * from public.price_agent_requests order by case when status = 'open' then 0 else 1 end, created_at desc limit 200`,
    );
    return NextResponse.json({ ok: true, requests: rows });
  }

  const [messages, rates, openRequests] = await Promise.all([
    glashQuery<any>(
      `select id, role, body, sources, created_at from public.price_agent_messages
        where viewer_key = $1 order by created_at desc limit 60`,
      [who.key],
    ),
    glashQuery<any>(
      `select id, name, material, unit, price_ngn, minimum_charge_ngn, finishing_note, lead_time_days, notes, active, sort_order,
              kind, deliverables, created_by, updated_by, updated_at
         from public.price_agent_rate_cards order by active desc, sort_order, name`,
    ),
    glashQuery<any>(`select count(*)::int n from public.price_agent_requests where status = 'open'`),
  ]);

  return NextResponse.json({
    ok: true,
    // Oldest first for reading; the query takes the newest so a long history
    // does not have to be loaded to see the end of it.
    messages: messages.reverse(),
    rates,
    open_requests: Number(openRequests[0]?.n || 0),
    can_manage: who.canManage,
    viewer_name: who.name,
  });
}

export async function POST(request: Request) {
  const who = await viewer();
  if (!who) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => ({} as any));
  const action = String(body?.action || "ask");

  if (action === "ask") {
    const question = String(body?.question || "").trim().slice(0, 500);
    if (question.length < 2) return NextResponse.json({ ok: false, error: "Ask about an item or a service." }, { status: 400 });
    const answer = await answerPriceQuestion(question);
    // Both halves of the exchange are kept, so somebody can come back to a
    // quote they gave and see exactly what they were told at the time.
    await glashQuery(
      `insert into public.price_agent_messages (viewer_key, role, body, sources)
       values ($1, 'user', $2, '[]'::jsonb), ($1, 'agent', $3, $4::jsonb)`,
      [who.key, question, answer.reply, JSON.stringify(answer.matches.map((match) => ({
        source: match.source, href: match.sourceHref, label: match.label,
      })))],
    ).catch(() => undefined);
    return NextResponse.json({
      ok: true,
      reply: answer.reply,
      matches: answer.matches,
      missing_label: answer.missingLabel,
    });
  }

  if (action === "clear") {
    await glashQuery(`delete from public.price_agent_messages where viewer_key = $1`, [who.key]);
    return NextResponse.json({ ok: true });
  }

  if (action === "request_price") {
    const label = String(body?.item_label || "").trim().slice(0, 160);
    const question = String(body?.question || label).trim().slice(0, 500);
    const note = String(body?.note || "").trim().slice(0, 1000);
    if (label.length < 2) return NextResponse.json({ ok: false, error: "Say which item needs a price." }, { status: 400 });

    // The same item asked about twice while the first ask is still open is one
    // ask, not two. The index enforces it; this returns the existing one so
    // the screen can say it is already with somebody.
    const existing = await glashMaybeOne<any>(
      `select * from public.price_agent_requests where lower(item_label) = lower($1) and status = 'open'`,
      [label],
    );
    if (existing) return NextResponse.json({ ok: true, request: existing, already_open: true });

    const created = await glashQuery<any>(
      `insert into public.price_agent_requests
         (asked_by_kind, asked_by_id, asked_by_name, asked_by_email, question, item_label, context_note)
       values ('admin', $1, $2, $3, $4, $5, $6)
       returning *`,
      [who.admin.memberId || null, who.name, who.admin.email || null, question, label, note || null],
    );

    await notifyAdminFeatureEvent({
      // Whoever may set a price, plus the people who own the money: a
      // salesperson should not have to know which of them is around.
      permissionKeys: [MANAGE, "finance.manage", "finance_quotations", "finance_invoices"],
      title: "A price is needed",
      body: `${who.name} asked what we charge for ${label}, and nothing on file answers it. Set a price so the next person is not guessing.`,
      link: "/admin/price-agent",
      eyebrow: "Price Agent",
      details: { Item: label, "Asked by": who.name, Question: question },
    }).catch(() => undefined);

    await logActivity({
      action: "price_agent.request", page: "price-agent", resource_type: "price_agent_request",
      resource_id: created[0].id, resource_label: label,
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, request: created[0] });
  }

  // Everything below changes what the company charges.
  if (!who.canManage) {
    return NextResponse.json({ ok: false, error: "Only someone who can set prices may change a rate." }, { status: 403 });
  }

  if (action === "save_rate") {
    const id = String(body?.id || "");
    const name = String(body?.name || "").trim().slice(0, 160);
    const unit = String(body?.unit || "sq_ft");
    const price = Number(body?.price_ngn);
    if (name.length < 2) return NextResponse.json({ ok: false, error: "Give the rate a name." }, { status: 400 });
    if (!Number.isFinite(price) || price < 0) return NextResponse.json({ ok: false, error: "Enter a price in naira." }, { status: 400 });
    if (!["sq_ft", "sq_m", "item", "linear_ft", "linear_m"].includes(unit)) {
      return NextResponse.json({ ok: false, error: "That unit is not one we price by." }, { status: 400 });
    }
    const numeric = (value: unknown) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    };
    // Printed work has a material; a service has deliverables. Asking for the
    // other one is how a form ends up with a blank nobody can fill in, so
    // whichever does not belong to this kind is not stored at all.
    const kind = body?.kind === "service" ? "service" : "print";
    const fields = [
      name,
      kind === "print" ? (String(body?.material || "").trim().slice(0, 160) || null) : null,
      unit,
      price,
      numeric(body?.minimum_charge_ngn),
      String(body?.finishing_note || "").trim().slice(0, 400) || null,
      numeric(body?.lead_time_days),
      String(body?.notes || "").trim().slice(0, 1000) || null,
      body?.active === false ? false : true,
      who.name,
      kind,
      kind === "service" ? (String(body?.deliverables || "").trim().slice(0, 1000) || null) : null,
    ];
    // A rate with this name and unit already exists.
    //
    // The database refuses it, which is right, but the refusal arrived as
    // "the rate could not be saved" and left the person staring at a form
    // with nothing wrong on it. Say which rate is in the way so they can edit
    // that one instead of inventing a different name for the same thing.
    const clash = await glashMaybeOne<any>(
      `select id, name, price_ngn from public.price_agent_rate_cards
        where lower(name) = lower($1) and unit = $2 and ($3::uuid is null or id <> $3::uuid)`,
      [name, unit, id || null],
    );
    if (clash) {
      return NextResponse.json({
        ok: false,
        error: `There is already a rate called "${clash.name}" charged the same way, at NGN ${Math.round(Number(clash.price_ngn)).toLocaleString("en-NG")}. Edit that one, or give this a name that tells them apart.`,
        clash_id: clash.id,
      }, { status: 409 });
    }

    const before = id
      ? await glashMaybeOne<any>(`select name, unit, price_ngn, active from public.price_agent_rate_cards where id=$1`, [id])
      : null;
    const row = id
      ? await glashQuery<any>(
        `update public.price_agent_rate_cards
            set name=$1, material=$2, unit=$3, price_ngn=$4, minimum_charge_ngn=$5,
                finishing_note=$6, lead_time_days=$7, notes=$8, active=$9, updated_by=$10,
                kind=$11, deliverables=$12, updated_at=now()
          where id=$13 returning *`,
        [...fields, id],
      )
      : await glashQuery<any>(
        `insert into public.price_agent_rate_cards
           (name, material, unit, price_ngn, minimum_charge_ngn, finishing_note, lead_time_days, notes, active, created_by, updated_by, kind, deliverables)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12) returning *`,
        fields,
      );
    // Who changed a price, and what it was before.
    //
    // A rate is what a client is charged, so "Admin changed something" is not
    // a record of anything. The previous figure is kept beside the new one so
    // a disputed quote can be traced to the person and the moment.
    await logActivity({
      action: id ? "price_agent.rate.update" : "price_agent.rate.create",
      page: "price-agent",
      resource_type: "price_agent_rate_card",
      resource_id: row[0]?.id,
      resource_label: name,
      metadata: {
        by: who.name,
        unit,
        kind,
        price_ngn: price,
        minimum_charge_ngn: fields[4],
        previous: before ? { price_ngn: Number(before.price_ngn), unit: before.unit, name: before.name, active: before.active } : null,
      },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true, rate: row[0] });
  }

  if (action === "delete_rate") {
    const id = String(body?.id || "");
    if (!id) return NextResponse.json({ ok: false, error: "Which rate?" }, { status: 400 });
    const removed = await glashMaybeOne<any>(`select name, unit, price_ngn from public.price_agent_rate_cards where id=$1`, [id]);
    await glashQuery(`delete from public.price_agent_rate_cards where id=$1`, [id]);
    await logActivity({
      action: "price_agent.rate.delete", page: "price-agent",
      resource_type: "price_agent_rate_card", resource_id: id,
      resource_label: removed?.name || id,
      metadata: { by: who.name, price_ngn: removed ? Number(removed.price_ngn) : null, unit: removed?.unit || null },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  }

  if (action === "answer_request") {
    const id = String(body?.id || "");
    const outcome = body?.outcome === "declined" ? "declined" : "answered";
    const note = String(body?.note || "").trim().slice(0, 1000);
    const price = Number(body?.answer_price_ngn);
    if (!id) return NextResponse.json({ ok: false, error: "Which request?" }, { status: 400 });
    if (outcome === "answered" && (!Number.isFinite(price) || price < 0)) {
      return NextResponse.json({ ok: false, error: "Enter the price, or decline with a reason." }, { status: 400 });
    }
    if (outcome === "declined" && note.length < 5) {
      return NextResponse.json({ ok: false, error: "Say why, so the person who asked knows what to do next." }, { status: 400 });
    }
    const updated = await glashQuery<any>(
      `update public.price_agent_requests
          set status=$2, answer_price_ngn=$3, answer_unit=$4, answer_note=$5,
              answered_by=$6, answered_at=now(), updated_at=now()
        where id=$1 returning *`,
      [id, outcome, outcome === "answered" ? price : null, String(body?.answer_unit || "item").slice(0, 32), note || null, who.name],
    );
    await logActivity({
      action: outcome === "answered" ? "price_agent.request.answer" : "price_agent.request.decline",
      page: "price-agent", resource_type: "price_agent_request", resource_id: id,
      resource_label: updated[0]?.item_label || id,
      metadata: {
        by: who.name,
        price_ngn: outcome === "answered" ? price : null,
        unit: String(body?.answer_unit || "item"),
        note: note || null,
        asked_by: updated[0]?.asked_by_name || null,
      },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true, request: updated[0] });
  }

  return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
}
