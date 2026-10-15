import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";

/**
 * What the year's money is actually telling us.
 *
 * The audit page could total things up but could not answer the questions a
 * studio owner actually asks: which work is worth selling more of, where the
 * money is leaking, who we depend on, and how long the cash lasts. These are
 * all answerable from the ledger with arithmetic, so none of this needs a
 * model: every number here can be traced to rows a person can go and read.
 */

export type MoneyPoint = { label: string; value: number; share: number; count: number };
export type TrendPoint = {
  month: string;
  tradingRevenue: number;
  financing: number;
  expenses: number;
  netTrading: number;
  netCash: number;
};
export type Recommendation = {
  kind: "push" | "cut" | "risk" | "watch";
  title: string;
  detail: string;
  /** The figure the advice rests on, so it can be checked. */
  evidence: string;
};

export type FinanceInsights = {
  period: { from: string; to: string };
  revenueByClient: MoneyPoint[];
  revenueByService: MoneyPoint[];
  expensesByCategory: Array<MoneyPoint & { trend: number }>;
  trend: TrendPoint[];
  concentration: { topClientShare: number; topClient: string | null; clientCount: number };
  receivables: { outstanding: number; overdue: number; oldestDays: number };
  burn: { monthlyAverage: number; monthsOfCover: number | null };
  recommendations: Recommendation[];
};

/** Free-text line items grouped into the families the studio actually sells. */
const SERVICE_FAMILIES: Array<{ family: string; test: RegExp }> = [
  // Order matters: the first family that matches wins, so the more specific
  // patterns come before the general ones. The words are taken from what the
  // team actually types on invoices, including the misspellings.
  { family: "Signage and environment", test: /\b(signage|sign|stairs|wall|pillar|billboard|fascia|fence|flex|framing|window graphics?|entrance|vehicle|branding of|environment)\b/i },
  { family: "Brand identity", test: /\b(brand identity|identity|logo|rebrand|brand guide|visual identity)\b/i },
  { family: "Subscription and retainer", test: /\b(subscription|retainer|monthly plan|package)\b/i },
  { family: "Web and product", test: /\b(website|web|app|ui|ux|landing|platform)\b/i },
  {
    family: "Print production",
    test: /\b(print|printing|calend(a|e)r|jotter|card|flyer|booklet|banner|sticker|bags?|packaging|paper|jacket|label|box|pouch|sachet|tea)\b/i,
  },
  { family: "Design services", test: /\b(design|artwork|graphic|social media|content|mockup)\b/i },
  { family: "Delivery and logistics", test: /\b(delivery|surcharge|logistics|courier|shipping|transport)\b/i },
];

function familyFor(name: string) {
  return SERVICE_FAMILIES.find((entry) => entry.test.test(name || ""))?.family || "Other work";
}

function share(value: number, total: number) {
  return total > 0 ? Math.round((value / total) * 1000) / 10 : 0;
}

export async function buildFinanceInsights(from: string, to: string): Promise<FinanceInsights> {
  const [clients, serviceLines, categories, monthly, invoices, payroll] = await Promise.all([
    glashQuery<{ client_name: string; collected: string; invoices: string }>(
      `select coalesce(nullif(trim(invoice.client_name), ''), 'Unnamed client') as client_name,
              sum(payment.amount)::text as collected,
              count(distinct invoice.id)::text as invoices
         from public.finance_invoice_payments payment
         join public.finance_invoices invoice on invoice.id = payment.invoice_id
        where payment.paid_on between $1::date and $2::date
        group by 1 order by sum(payment.amount) desc`,
      [from, to],
    ).catch(() => []),
    glashQuery<{ name: string; billed: string; lines: string }>(
      `select item.name, sum(item.total)::text as billed, count(*)::text as lines
         from public.finance_invoice_items item
         join public.finance_invoices invoice on invoice.id = item.invoice_id
        where invoice.issue_date between $1::date and $2::date
        group by 1`,
      [from, to],
    ).catch(() => []),
    glashQuery<{ category: string; total: string; items: string; recent: string; earlier: string }>(
      `select coalesce(nullif(trim(category), ''), 'Uncategorised') as category,
              sum(amount)::text as total,
              count(*)::text as items,
              -- The last 90 days against the 90 before, so a category that is
              -- quietly growing is visible rather than just large.
              sum(amount) filter (where spent_on >= (now() - interval '90 days')::date)::text as recent,
              sum(amount) filter (where spent_on >= (now() - interval '180 days')::date
                                    and spent_on < (now() - interval '90 days')::date)::text as earlier
         from public.finance_expenditures
        where spent_on between $1::date and $2::date
        group by 1 order by sum(amount) desc`,
      [from, to],
    ).catch(() => []),
    glashQuery<{ month: string; trading: string; financing: string; spent: string }>(
      `with months as (
         select to_char(generate_series($1::date, $2::date, interval '1 month'), 'YYYY-MM') as month
       )
       select m.month,
              coalesce((select sum(p.amount) from public.finance_invoice_payments p
                         where to_char(p.paid_on, 'YYYY-MM') = m.month), 0)
            + coalesce((select sum(i.amount) from public.finance_inflows i
                         where to_char(i.received_on, 'YYYY-MM') = m.month
                           and i.inflow_kind not in ('loan','owner_capital','internal_transfer','refund')), 0) as trading,
              coalesce((select sum(i.amount) from public.finance_inflows i
                         where to_char(i.received_on, 'YYYY-MM') = m.month
                           and i.inflow_kind in ('loan','owner_capital')), 0) as financing,
              coalesce((select sum(e.amount) from public.finance_expenditures e
                         where to_char(e.spent_on, 'YYYY-MM') = m.month), 0)
            + coalesce((select sum(r.total) from public.finance_payroll_runs r
                         where r.period = m.month), 0) as spent
         from months m order by m.month`,
      [from, to],
    ).catch(() => []),
    glashQuery<{ outstanding: string; overdue: string; oldest: string }>(
      `select coalesce(sum(coalesce(balance_due, total - coalesce(amount_paid, 0))), 0)::text as outstanding,
              coalesce(sum(coalesce(balance_due, total - coalesce(amount_paid, 0)))
                       filter (where due_date is not null and due_date < current_date), 0)::text as overdue,
              coalesce(max(current_date - due_date) filter (where due_date is not null and due_date < current_date), 0)::text as oldest
         from public.finance_invoices
        where status not in ('paid', 'cancelled', 'draft')`,
    ).catch(() => []),
    glashQuery<{ period: string; total: string }>(
      `select period, total::text from public.finance_payroll_runs`,
    ).catch(() => []),
  ]);

  const revenueTotal = clients.reduce((sum, row) => sum + Number(row.collected || 0), 0);
  const revenueByClient: MoneyPoint[] = clients.slice(0, 12).map((row) => ({
    label: row.client_name,
    value: Number(row.collected || 0),
    share: share(Number(row.collected || 0), revenueTotal),
    count: Number(row.invoices || 0),
  }));

  // Line items grouped into families, since the names are free text.
  const families = new Map<string, { value: number; count: number }>();
  for (const line of serviceLines) {
    const family = familyFor(line.name);
    const entry = families.get(family) || { value: 0, count: 0 };
    entry.value += Number(line.billed || 0);
    entry.count += Number(line.lines || 0);
    families.set(family, entry);
  }
  const billedTotal = Array.from(families.values()).reduce((sum, entry) => sum + entry.value, 0);
  const revenueByService: MoneyPoint[] = Array.from(families.entries())
    .map(([label, entry]) => ({ label, value: entry.value, share: share(entry.value, billedTotal), count: entry.count }))
    .sort((a, b) => b.value - a.value);

  const spendTotal = categories.reduce((sum, row) => sum + Number(row.total || 0), 0);
  const expensesByCategory = categories.map((row) => {
    const recent = Number(row.recent || 0);
    const earlier = Number(row.earlier || 0);
    return {
      label: row.category,
      value: Number(row.total || 0),
      share: share(Number(row.total || 0), spendTotal),
      count: Number(row.items || 0),
      // Percentage change between the last quarter and the one before it.
      trend: earlier > 0 ? Math.round(((recent - earlier) / earlier) * 100) : recent > 0 ? 100 : 0,
    };
  });

  const payrollByMonth = new Map(payroll.map((row) => [row.period, Number(row.total || 0)]));
  const trend: TrendPoint[] = monthly.map((row) => {
    const tradingRevenue = Number(row.trading || 0);
    const financing = Number(row.financing || 0);
    const expenses = Number(row.spent || 0) + (payrollByMonth.has(row.month) ? 0 : 0);
    return {
      month: row.month,
      tradingRevenue,
      financing,
      expenses,
      netTrading: tradingRevenue - expenses,
      netCash: tradingRevenue + financing - expenses,
    };
  });

  const monthsWithSpend = trend.filter((point) => point.expenses > 0);
  const monthlyAverage = monthsWithSpend.length
    ? monthsWithSpend.reduce((sum, point) => sum + point.expenses, 0) / monthsWithSpend.length
    : 0;
  const monthlyTradingAverage = monthsWithSpend.length
    ? monthsWithSpend.reduce((sum, point) => sum + point.tradingRevenue, 0) / monthsWithSpend.length
    : 0;
  const monthlyGap = monthlyAverage - monthlyTradingAverage;

  const receivableRow = invoices[0];
  const receivables = {
    outstanding: Number(receivableRow?.outstanding || 0),
    overdue: Number(receivableRow?.overdue || 0),
    oldestDays: Number(receivableRow?.oldest || 0),
  };

  const concentration = {
    topClient: revenueByClient[0]?.label || null,
    topClientShare: revenueByClient[0]?.share || 0,
    clientCount: clients.length,
  };

  return {
    period: { from, to },
    revenueByClient,
    revenueByService,
    expensesByCategory,
    trend,
    concentration,
    receivables,
    burn: {
      monthlyAverage,
      // How many months the receivables would cover the shortfall for. Null
      // when the business is not spending more than it earns.
      monthsOfCover: monthlyGap > 0 ? Math.round((receivables.outstanding / monthlyGap) * 10) / 10 : null,
    },
    recommendations: recommend({
      revenueByService,
      expensesByCategory,
      concentration,
      receivables,
      monthlyAverage,
      monthlyTradingAverage,
      trend,
    }),
  };
}

/**
 * The advice, derived from the figures rather than from an opinion.
 *
 * Each recommendation carries the number it rests on, so it can be argued
 * with. Nothing here is a guess: if the data does not support a point, the
 * point is not made.
 */
function recommend(input: {
  revenueByService: MoneyPoint[];
  expensesByCategory: Array<MoneyPoint & { trend: number }>;
  concentration: { topClient: string | null; topClientShare: number; clientCount: number };
  receivables: { outstanding: number; overdue: number; oldestDays: number };
  monthlyAverage: number;
  monthlyTradingAverage: number;
  trend: TrendPoint[];
}): Recommendation[] {
  const out: Recommendation[] = [];
  const money = (value: number) => `NGN ${Math.round(value).toLocaleString()}`;

  // What to sell more of: the biggest earner, named plainly.
  // "Other work" is the bucket for line items the grouping could not place.
  // Telling somebody to sell more of it is not advice, so it is skipped and
  // reported as a data-quality point instead.
  const named = input.revenueByService.filter((entry) => entry.label !== "Other work");
  const leader = named[0];
  const unplaced = input.revenueByService.find((entry) => entry.label === "Other work");
  if (unplaced && unplaced.share >= 20) {
    out.push({
      kind: "watch",
      title: `${unplaced.share}% of billed work is not categorised`,
      detail: `${unplaced.count} invoice lines could not be placed into a service family, so the picture of what sells best is incomplete. Naming line items consistently would sharpen every number on this page.`,
      evidence: `${money(unplaced.value)} unplaced`,
    });
  }
  if (leader && leader.share >= 15) {
    out.push({
      kind: "push",
      title: `Sell more ${leader.label.toLowerCase()}`,
      detail: `It is the largest single source of billed work at ${leader.share}% of everything invoiced, across ${leader.count} line items. Work that already sells is cheaper to sell again than work that does not.`,
      evidence: `${money(leader.value)} billed`,
    });
  }
  // A family that sells rarely but at a high value per job is worth pushing too.
  const highValue = named
    .filter((entry) => entry.count > 0 && entry.count <= 5 && entry.value / entry.count > 250_000)
    .sort((a, b) => b.value / b.count - a.value / a.count)[0];
  if (highValue && highValue.label !== leader?.label) {
    out.push({
      kind: "push",
      title: `${highValue.label} earns the most per job`,
      detail: `Only ${highValue.count} of these were sold, but each one averaged ${money(highValue.value / highValue.count)}. Selling one more of these is worth more than several small jobs.`,
      evidence: `${money(highValue.value / highValue.count)} per job`,
    });
  }

  // Where the money goes, and what is growing.
  const biggestCost = input.expensesByCategory[0];
  if (biggestCost && biggestCost.share >= 15) {
    out.push({
      kind: "cut",
      title: `${biggestCost.label} is the largest cost`,
      detail: `It is ${biggestCost.share}% of everything spent, across ${biggestCost.count} payments. A tenth off this one category saves ${money(biggestCost.value * 0.1)} a year, which is more than trimming several smaller ones.`,
      evidence: `${money(biggestCost.value)} spent`,
    });
  }
  const growing = input.expensesByCategory
    .filter((entry) => entry.trend >= 25 && entry.value > 100_000)
    .sort((a, b) => b.trend - a.trend)[0];
  if (growing && growing.label !== biggestCost?.label) {
    out.push({
      kind: "watch",
      title: `${growing.label} is growing fast`,
      detail: `Spending here is up ${growing.trend}% on the previous quarter. Worth knowing whether that is work being won or costs drifting.`,
      evidence: `up ${growing.trend}% quarter on quarter`,
    });
  }

  // Dependence on one client is the risk that ends studios.
  if (input.concentration.topClient && input.concentration.topClientShare >= 25) {
    out.push({
      kind: "risk",
      title: `${input.concentration.topClientShare}% of revenue comes from one client`,
      detail: `${input.concentration.topClient} alone accounts for that, out of ${input.concentration.clientCount} paying clients. Losing them would take that share of income with it.`,
      evidence: `${input.concentration.topClientShare}% from ${input.concentration.topClient}`,
    });
  }

  // Money already earned but not collected is the cheapest money to chase.
  if (input.receivables.overdue > 0) {
    out.push({
      kind: "risk",
      title: `${money(input.receivables.overdue)} is overdue`,
      detail: `The oldest unpaid invoice is ${input.receivables.oldestDays} days past its due date. This is work already done, so collecting it costs nothing but the asking.`,
      evidence: `${money(input.receivables.outstanding)} outstanding in total`,
    });
  }

  // The gap between earning and spending, stated plainly.
  if (input.monthlyAverage > input.monthlyTradingAverage && input.monthlyTradingAverage > 0) {
    const gap = input.monthlyAverage - input.monthlyTradingAverage;
    out.push({
      kind: "risk",
      title: `Spending exceeds earnings by ${money(gap)} a month`,
      detail: `The business spends ${money(input.monthlyAverage)} a month on average and earns ${money(input.monthlyTradingAverage)} from trading. The difference has been covered by loans and capital rather than by sales.`,
      evidence: `${money(gap)} a month`,
    });
  }

  return out;
}
