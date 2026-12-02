import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { hasPermission } from "@/lib/admin-permissions";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What clients did with the documents we sent them.
 *
 * Proposals and invoices are recorded identically (deal_proposal_views and
 * invoice_views share a shape), so every figure below is computed the same way
 * for both and the two halves of the page can be read against each other.
 *
 * Only 'client' openings count as reads. A link-preview bot fetching the page
 * because the link was pasted into WhatsApp is kept separately, because "it
 * was forwarded" is worth knowing, and our own staff opening a document never
 * counts at all.
 */
const WINDOWS: Record<string, string> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
  all: "100 years",
};

type Totals = {
  sent: string; opened: string; reads: string; readers: string;
  shares: string; seconds: string; depth: string; opened_prev: string;
  first_hour: string; same_day: string;
};

export async function GET(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "dashboard");
  if (denied) return denied;

  // Whether a document was opened is a dashboard question; what it is worth is
  // a finance one. A sub-admin who can see the analytics page but not the
  // invoice section gets the readings with the money left out, rather than
  // either a locked page or a widened permission.
  const seesMoney = session?.role === "super_admin"
    || hasPermission(session?.permissions || [], "finance_invoices")
    || hasPermission(session?.permissions || [], "finance");

  const requested = String(req.nextUrl.searchParams.get("window") || "30d");
  const window = WINDOWS[requested] ? requested : "30d";
  const interval = WINDOWS[window];
  const since = `now() - interval '${interval}'`;

  /**
   * The headline figures for one document kind.
   *
   * `sent` counts documents that went out in the window; everything else
   * counts the openings themselves, so a proposal sent last month and read
   * today still shows its read.
   */
  const summary = (doc: "proposal" | "invoice") => {
    const views = doc === "proposal" ? "public.deal_proposal_views" : "public.invoice_views";
    const key = doc === "proposal" ? "proposal_id" : "invoice_id";
    const sentFrom = doc === "proposal"
      ? `select count(*) from public.deal_proposals where sent_at >= ${since}`
      : `select count(*) from public.finance_invoices where created_at >= ${since} and deleted_at is null and status <> 'draft'`;
    return glashMaybeOne<Totals>(
      `select
         (${sentFrom})::text as sent,
         count(distinct ${key}) filter (where kind = 'client' and viewed_at >= ${since})::text as opened,
         count(*) filter (where kind = 'client' and viewed_at >= ${since})::text as reads,
         count(distinct visitor_key) filter (where kind = 'client' and viewed_at >= ${since})::text as readers,
         count(*) filter (where kind = 'preview' and viewed_at >= ${since})::text as shares,
         coalesce(sum(seconds_active) filter (where kind = 'client' and viewed_at >= ${since}), 0)::text as seconds,
         coalesce(round(avg(nullif(max_depth, 0)) filter (where kind = 'client' and viewed_at >= ${since})), 0)::text as depth,
         count(distinct ${key}) filter (where kind = 'client' and viewed_at >= ${since} - interval '${interval}' and viewed_at < ${since})::text as opened_prev,
         count(*) filter (where kind = 'client' and viewed_at >= ${since} and seconds_active >= 60)::text as first_hour,
         count(*) filter (where kind = 'client' and viewed_at >= ${since} and max_depth >= 80)::text as same_day
       from ${views}`,
    ).catch(() => null);
  };

  /** A grouped count over the openings of one document kind. */
  const breakdown = (doc: "proposal" | "invoice", column: string, limit = 10) =>
    glashQuery<{ label: string; reads: string; readers: string }>(
      `select coalesce(nullif(trim(${column}), ''), '') as label,
              count(*)::text as reads,
              count(distinct coalesce(visitor_key, id::text))::text as readers
         from ${doc === "proposal" ? "public.deal_proposal_views" : "public.invoice_views"}
        where kind = 'client' and viewed_at >= ${since}
        group by 1 order by count(*) desc, 1 limit ${limit}`,
    ).catch(() => []);

  try {
    const [
      proposalTotals, invoiceTotals,
      proposalDevices, invoiceDevices, proposalPlaces, invoicePlaces,
      proposalRows, invoiceRows, timeline, waiting,
    ] = await Promise.all([
      summary("proposal"),
      summary("invoice"),
      breakdown("proposal", "device_type", 6),
      breakdown("invoice", "device_type", 6),
      breakdown("proposal", "coalesce(nullif(city, ''), country)", 12),
      breakdown("invoice", "coalesce(nullif(city, ''), country)", 12),

      // Document by document, so a name can be clicked through to the record
      // it belongs to. Ordered by the most recent reading.
      glashQuery<Record<string, string>>(
        `select p.id::text as id, p.public_token::text as token, p.brand_name as who, p.title as label,
                p.status, p.stage, p.deal_value::text as value, p.currency,
                p.sent_at::text as sent_at,
                count(v.id) filter (where v.kind = 'client')::text as reads,
                count(distinct v.visitor_key) filter (where v.kind = 'client')::text as readers,
                count(v.id) filter (where v.kind = 'preview')::text as shares,
                coalesce(sum(v.seconds_active) filter (where v.kind = 'client'), 0)::text as seconds,
                coalesce(max(v.max_depth) filter (where v.kind = 'client'), 0)::text as depth,
                min(v.viewed_at) filter (where v.kind = 'client')::text as first_read,
                max(v.viewed_at) filter (where v.kind = 'client')::text as last_read,
                max(coalesce(nullif(v.city, ''), v.country)) filter (where v.kind = 'client') as place,
                max(v.device_type) filter (where v.kind = 'client') as device
           from public.deal_proposals p
           left join public.deal_proposal_views v on v.proposal_id = p.id
          where p.sent_at >= ${since} or v.viewed_at >= ${since}
          group by p.id
          order by max(v.viewed_at) desc nulls last, p.sent_at desc nulls last
          limit 150`,
      ).catch(() => []),

      glashQuery<Record<string, string>>(
        `select i.id::text as id, i.public_token as token, i.client_name as who, i.invoice_number as label,
                i.status, null as stage, i.total::text as value, i.currency,
                i.issue_date::text as sent_at,
                count(v.id) filter (where v.kind = 'client')::text as reads,
                count(distinct v.visitor_key) filter (where v.kind = 'client')::text as readers,
                count(v.id) filter (where v.kind = 'preview')::text as shares,
                coalesce(sum(v.seconds_active) filter (where v.kind = 'client'), 0)::text as seconds,
                coalesce(max(v.max_depth) filter (where v.kind = 'client'), 0)::text as depth,
                min(v.viewed_at) filter (where v.kind = 'client')::text as first_read,
                max(v.viewed_at) filter (where v.kind = 'client')::text as last_read,
                max(coalesce(nullif(v.city, ''), v.country)) filter (where v.kind = 'client') as place,
                max(v.device_type) filter (where v.kind = 'client') as device,
                i.amount_paid::text as paid, i.balance_due::text as balance
           from public.finance_invoices i
           left join public.invoice_views v on v.invoice_id = i.id
          where i.deleted_at is null and i.status <> 'draft'
            and (i.created_at >= ${since} or v.viewed_at >= ${since})
          group by i.id
          order by max(v.viewed_at) desc nulls last, i.created_at desc
          limit 150`,
      ).catch(() => []),

      // Reads per day, both kinds on one axis.
      glashQuery<{ bucket: string; proposals: string; invoices: string }>(
        `select to_char(d.bucket, 'YYYY-MM-DD') as bucket,
                (select count(*) from public.deal_proposal_views v
                  where v.kind = 'client' and v.viewed_at >= d.bucket and v.viewed_at < d.bucket + interval '1 day')::text as proposals,
                (select count(*) from public.invoice_views v
                  where v.kind = 'client' and v.viewed_at >= d.bucket and v.viewed_at < d.bucket + interval '1 day')::text as invoices
           from generate_series((now() at time zone 'utc')::date - (case when $1 = '24h' then 1 when $1 = '7d' then 6 when $1 = '90d' then 89 when $1 = 'all' then 89 else 29 end),
                                (now() at time zone 'utc')::date, interval '1 day') as d(bucket)
          order by d.bucket`,
        [window],
      ).catch(() => []),

      // Sent, but never opened by the client. The follow-up list.
      glashQuery<Record<string, string>>(
        `select 'proposal' as doc, p.id::text as id, p.public_token::text as token,
                p.brand_name as who, p.title as label, p.sent_at::text as sent_at
           from public.deal_proposals p
          where p.sent_at is not null and p.sent_at >= ${since}
            and not exists (select 1 from public.deal_proposal_views v where v.proposal_id = p.id and v.kind = 'client')
          union all
         select 'invoice' as doc, i.id::text as id, i.public_token as token,
                i.client_name as who, i.invoice_number as label, i.issue_date::text as sent_at
           from public.finance_invoices i
          where i.deleted_at is null and i.status in ('sent', 'overdue') and i.created_at >= ${since}
            and not exists (select 1 from public.invoice_views v where v.invoice_id = i.id and v.kind = 'client')
          order by sent_at desc nulls last
          limit 60`,
      ).catch(() => []),
    ]);

    const n = (value: string | null | undefined) => Number(value || 0);
    const totalsOf = (row: Totals | null) => ({
      sent: n(row?.sent),
      opened: n(row?.opened),
      openedPrevious: n(row?.opened_prev),
      reads: n(row?.reads),
      readers: n(row?.readers),
      shares: n(row?.shares),
      seconds: n(row?.seconds),
      averageDepth: n(row?.depth),
      readPastAMinute: n(row?.first_hour),
      readToTheEnd: n(row?.same_day),
    });
    const listOf = (rows: Array<{ label: string; reads: string; readers: string }>) =>
      rows.map((row) => ({ label: row.label, reads: n(row.reads), readers: n(row.readers) }));
    const docOf = (doc: "proposal" | "invoice") => (row: Record<string, string>) => ({
      doc,
      id: row.id,
      token: row.token || null,
      who: row.who || "",
      label: row.label || "",
      status: row.status || "",
      stage: row.stage || "",
      value: seesMoney ? n(row.value) : 0,
      currency: row.currency || "NGN",
      sentAt: row.sent_at || null,
      reads: n(row.reads),
      readers: n(row.readers),
      shares: n(row.shares),
      seconds: n(row.seconds),
      depth: n(row.depth),
      firstRead: row.first_read || null,
      lastRead: row.last_read || null,
      place: row.place || "",
      device: row.device || "",
      paid: !seesMoney || row.paid === undefined ? null : n(row.paid),
      balance: !seesMoney || row.balance === undefined ? null : n(row.balance),
    });

    return NextResponse.json(
      {
        ok: true,
        window,
        // The page hides its value column when this is false.
        showsValue: seesMoney,
        generatedAt: new Date().toISOString(),
        proposals: {
          totals: totalsOf(proposalTotals),
          devices: listOf(proposalDevices),
          places: listOf(proposalPlaces),
          rows: proposalRows.map(docOf("proposal")),
        },
        invoices: {
          totals: totalsOf(invoiceTotals),
          devices: listOf(invoiceDevices),
          places: listOf(invoicePlaces),
          rows: invoiceRows.map(docOf("invoice")),
        },
        timeline: timeline.map((row) => ({ bucket: row.bucket, proposals: n(row.proposals), invoices: n(row.invoices) })),
        waiting: waiting.map((row) => ({
          doc: row.doc as "proposal" | "invoice",
          id: row.id,
          token: row.token || null,
          who: row.who || "",
          label: row.label || "",
          sentAt: row.sent_at || null,
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Document analytics could not be read." },
      { status: 500 },
    );
  }
}
