/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse, after } from "next/server";
import { companyProfileBytes, currentCompanyProfile, proposalPdf } from "@/lib/deal-company-profile";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getSupabaseAdmin } from "@/lib/supabase";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { fetchPublicPage, researchPublicSite, searchOpenWeb, type SiteResearch } from "@/lib/sales-growth-research";
import { AUDIT_TOUCHPOINTS, buildDealBrandAudit, buildDealProposalContent, buildProposalDeck, buildProposalDirectMessage, buildProposalEmail, readProposalBrief, buildProposalEmailOpening, buildStraightforwardProposalEmail, firstEmailAsProposalMessage, proposalRewriteSpec, rewriteProposalField, type DealAuditContent, type DealProposalContent } from "@/lib/deals-ai";
import { assessBrandConsistency, type BrandFinding } from "@/lib/prospect-brand";
import { dedupeProspects, parseProspectRows } from "@/lib/prospect-list-parser";
import { buildPipeline, recordProspectEvent } from "@/lib/deal-pipeline";
import { buildPipelineDetail } from "@/lib/deal-pipeline-detail";
import { CONVERSATION_CHANNELS } from "@/lib/deal-pipeline-stages";
import { resolveCompanyClock } from "@/lib/business-hours";
import { COUNTRIES } from "@/lib/countries";
import { parseProposalBrief } from "@/lib/proposal-brief";
import { countryIsoFrom, dedupeChannels, outreachMessageWithLink, socialChannel, whatsAppChannel, type OutreachChannel } from "@/lib/proposal-outreach";
import { listProposalVisits } from "@/lib/proposal-views";
import { archiveRecords } from "@/lib/deleted-archive";
import { firstContactableEmail } from "@/lib/email-infrastructure";
import { warmProposalPreview } from "@/lib/proposal-preview";
import { sweepSocialPresence } from "@/lib/deal-audit-social";
import { emptyDeck, normalizeDeck, proposalKind, PROPOSAL_STAGES, type ProposalDeck } from "@/lib/proposal-deck";
import { writeProcessColumns } from "@/lib/proposal-process-columns";
import { clientSafeClaims } from "@/lib/prospect-claims";
import { stackPitch } from "@/lib/prospect-stack-pitch";
import { brandedEmailHtml } from "@/lib/email-template";
import { emailSenderAlignmentWarning, sendEmail, verifyEmailReady } from "@/lib/email-from";
import { logActivity } from "@/lib/activity-log";
import { applyResearchOverrides, mergeResearchOverrides } from "@/lib/prospect-research-overrides";
import { CDS_SENDER, cleanCopy } from "@/lib/ai/cds-voice";
import { friendlyCompanyName } from "@/lib/prospect-outreach-writer";
import { emailCoverHtml, isEmailCoverPath, loadEmailCover } from "@/lib/email-cover";
import { sendProposalNow, type ProposalSendInput } from "@/lib/proposal-send";
import { cancelScheduledProposalSend, listScheduledProposalSends, scheduleProposalSend } from "@/lib/proposal-schedule";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function str(value: unknown, max = 4000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function uuid(value: unknown) {
  const candidate = str(value, 80);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate) ? candidate : "";
}

function publicUrl(value: unknown) {
  const input = str(value, 1000);
  if (!input) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
    return ["http:", "https:"].includes(url.protocol) && url.hostname ? url.toString() : "";
  } catch {
    return "";
  }
}

function socialPlatform(url: string) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes("linkedin")) return "linkedin";
    if (host.includes("facebook")) return "facebook";
    if (host === "x.com" || host.endsWith(".x.com") || host.includes("twitter")) return "x";
    if (host.includes("instagram")) return "instagram";
    if (host.includes("youtube")) return "youtube";
    if (host.includes("tiktok")) return "tiktok";
  } catch {
    /* The URL was already validated by publicUrl. */
  }
  return "social";
}

function auditSocials(value: unknown, singleUrl = "") {
  const output: Array<{ platform: string; url: string }> = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const url = publicUrl(item.url);
    if (!url || output.some((entry) => entry.url === url)) continue;
    output.push({ platform: str(item.platform, 40) || socialPlatform(url), url });
  }
  const url = publicUrl(singleUrl);
  if (url && !output.some((entry) => entry.url === url)) output.push({ platform: socialPlatform(url), url });
  return output.slice(0, 8);
}

async function inspectBrandIdentity(brandName: string, targetUrl: string, socials: Array<{ platform: string; url: string }>): Promise<BrandFinding[]> {
  if (!socials.length) return [];
  try {
    const page = await fetchPublicPage(targetUrl);
    return await assessBrandConsistency({
      companyName: brandName,
      siteHtml: page.html,
      siteUrl: page.url,
      socials,
    });
  } catch {
    return [];
  }
}

function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character] || character);
}

function proposalContent(value: unknown): DealProposalContent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const list = (entry: unknown, max: number) => Array.isArray(entry)
    ? entry.map((item) => str(item, 800)).filter(Boolean).slice(0, max)
    : [];
  const metrics = Array.isArray(input.market_metrics) ? input.market_metrics.flatMap((entry) => {
    const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const label = str(item.label, 180);
    const metricValue = str(item.value, 100);
    if (!label || !metricValue) return [];
    return [{ label, value: metricValue, context: str(item.context, 600), source_url: publicUrl(item.source_url) }];
  }).slice(0, 8) : [];
  return {
    executive_summary: str(input.executive_summary, 5000),
    current_state: str(input.current_state, 8000),
    opportunity: str(input.opportunity, 8000),
    proposed_approach: str(input.proposed_approach, 8000),
    deliverables: list(input.deliverables, 12),
    market_metrics: metrics,
    expected_impact: list(input.expected_impact, 10),
    timeline: str(input.timeline, 3000),
    next_step: str(input.next_step, 3000),
  };
}

function stageValue(value: unknown) {
  const candidate = str(value, 40);
  return PROPOSAL_STAGES.some((stage) => stage.key === candidate) || candidate === "archived" ? candidate : "";
}

// The funnel stage is the field the team manages; status stays in step with it
// so the public proposal link keeps working while a deal moves.
function statusForStage(stage: string) {
  if (stage === "won") return "accepted";
  if (stage === "lost") return "declined";
  if (stage === "archived") return "archived";
  if (stage === "negotiation") return "sent";
  return stage;
}

async function recordProposalEvent(input: {
  proposalId: string;
  type: "created" | "edited" | "sent" | "viewed" | "downloaded" | "stage_changed" | "note";
  actor?: string | null;
  detail?: string | null;
  metadata?: Record<string, unknown>;
}) {
  await glashQuery(
    `insert into public.deal_proposal_events (proposal_id,event_type,actor,detail,metadata) values ($1,$2,$3,$4,$5)`,
    [input.proposalId, input.type, input.actor || null, input.detail || null, JSON.stringify(input.metadata || {})],
  );
}

async function signedProposalRows() {
  /**
   * Each proposal with whether the company behind it was ever researched.
   *
   * A proposal written from an unresearched record looks exactly like any
   * other in the list, which is how Bestest OU sat there with nothing behind
   * it. The flag is computed here rather than guessed in the browser, and it
   * reads enriched_at rather than the status word, because that is the moment
   * research actually finished.
   *
   * A proposal with no company record at all is somebody's own brief, not an
   * unresearched register row, so it is not flagged.
   */
  const rows = await glashQuery<any>(
    `select d.*,
            case
              when d.prospect_id is null then 'manual'
              when c.id is null then 'manual'
              when c.enriched_at is not null and c.enrichment_status = 'enriched' then 'researched'
              else 'unresearched'
            end as research_state
       from public.deal_proposals d
       left join public.prospect_companies c on c.prospect_id = d.prospect_id
      order by d.updated_at desc limit 200`,
  );
  const storage = getSupabaseAdmin() as any;
  return Promise.all(rows.map(async (row) => {
    if (!row.cover_storage_path) return { ...row, cover_preview_url: null };
    const { data } = await storage.storage.from("deals-assets").createSignedUrl(row.cover_storage_path, 3600);
    return { ...row, cover_preview_url: data?.signedUrl || null };
  }));
}

/**
 * What a proposal starts from when it is raised off an existing record.
 *
 * A directory company, a brand audit and a checklist entry each already carry
 * the brand, the site and the reason we are writing, so the create form's
 * fields are read off them rather than retyped. Anything the caller passes by
 * hand still wins; this only fills the gaps.
 */
/** The focus is the brief the proposal is written from, so it has room for the research behind it. */
const PROPOSAL_FOCUS_MAX = 4000;

/** What the proposal argues, drawn from a company's research (as the team corrected it). */
function researchFocus(company: any) {
  // Everything that reaches a proposal passes the same gate the first email
  // uses: an observation we can point at, never a note about what our own
  // checks could not see.
  const list = (value: unknown) => clientSafeClaims(value);
  // A website our own checker confirmed as PHP is work in its own right, and
  // the proposal has to name it: it is usually the largest single item in the
  // scope and the one with a reason behind it the client can check.
  const pitch = stackPitch(company);
  const services = (Array.isArray(company.service_fit) ? company.service_fit : [])
    .map((entry: any) => entry?.service ? `${entry.service}${entry.reason ? ` (${entry.reason})` : ""}` : "")
    .filter(Boolean);
  return [
    String(company.outreach_angle || "").trim(),
    // The headings a proposal is argued under. They say what there is to gain,
    // because a brief that opens with "what is holding them back" produces a
    // proposal that opens by telling a company its work is poor.
    list(company.pain_points).length ? `Where the opportunity is: ${list(company.pain_points).slice(0, 4).join("; ")}.` : "",
    list(company.how_we_help).length ? `What CDS Space would deliver: ${list(company.how_we_help).slice(0, 4).join("; ")}.` : "",
    services.length ? `Services that fit: ${services.slice(0, 4).join("; ")}.` : "",
    list(company.website_findings).length ? `Where the brand stands today: ${list(company.website_findings).slice(0, 3).join("; ")}.` : "",
    pitch ? pitch.proposalPoint : "",
  ].filter(Boolean).join("\n\n");
}


/**
 * Reads the live site if it will let us, and shrugs if it will not.
 *
 * A well defended site answers an automated client with 403 or 429. That is
 * the site working as intended, and it says nothing about the company. It used
 * to abort the whole request, so a proposal could not be written at all for
 * exactly the kind of company most worth writing one for. The research is an
 * enhancement: the brief, the team's recommendations and the market sources
 * are what the proposal is argued from, and those are already in hand.
 */
async function readSiteIfAllowed(targetUrl: string): Promise<{ research: SiteResearch | null; note: string }> {
  if (!targetUrl) return { research: null, note: "" };
  try {
    return { research: await researchPublicSite(targetUrl, true), note: "" };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "it could not be read";
    const refused = /responded (?:401|403|405|406|429|503)/i.test(reason);
    return {
      research: null,
      note: refused
        ? `The website turned away our automated read (${reason.replace(/\.$/, "")}), which is normal for a protected site. The proposal was written from the brief and the market sources instead.`
        : `The website could not be read this time (${reason.replace(/\.$/, "")}). The proposal was written from the brief and the market sources instead.`,
    };
  }
}

async function proposalSeed(body: Record<string, unknown>) {
  const empty = {
    brand_name: "", target_url: "", social_url: "", focus_area: "",
    recipient_email: "", prospect_id: null as string | null, audit_id: null as string | null,
  };

  const companyId = uuid(body.company_id);
  if (companyId) {
    const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [companyId]);
    if (!company) return { error: "That company is no longer in the directory.", status: 404 } as const;
    const lead = await glashMaybeOne<any>(
      `select email from public.prospect_company_contacts
        where company_id=$1 and email is not null
        order by case when seniority='decision_maker' then 0 else 1 end limit 1`,
      [companyId],
    );
    // The focus is the research talking: what is wrong, and what we would do.
    // A company already on the checklist uses the research as corrected there.
    const checklist = company.prospect_id
      ? await glashMaybeOne<any>(`select research_overrides from public.deal_prospects where id=$1`, [company.prospect_id])
      : null;
    const focus = researchFocus(applyResearchOverrides(company, checklist?.research_overrides));
    return {
      ...empty,
      brand_name: company.company_name || "",
      target_url: publicUrl(company.website),
      social_url: publicUrl(company.socials?.[0]?.url),
      focus_area: str(focus, PROPOSAL_FOCUS_MAX) || `Brand, website and communication work for ${company.company_name}.`,
      // Skips the hostmaster and registrar mailboxes a crawl turns up beside
      // the real ones: a proposal addressed to cloud-dns-hostmaster@google.com
      // goes to Google, not to the company it is about.
      recipient_email: str(firstContactableEmail([lead?.email, ...(company.emails || []).map((entry: { email?: string }) => entry?.email)]), 320),
      prospect_id: company.prospect_id || null,
    };
  }

  const auditId = uuid(body.audit_id);
  if (auditId) {
    const audit = await glashMaybeOne<any>(`select * from public.deal_brand_audits where id=$1`, [auditId]);
    if (!audit) return { error: "That brand audit no longer exists.", status: 404 } as const;
    const content = audit.content || {};
    // The audit already argued the case, so the proposal opens from its own
    // summary and the actions it ranked first.
    const focus = [
      content.summary || "",
      (content.recommendations || []).length
        ? `Priorities from the audit: ${[...(content.recommendations || [])].sort((a: any, b: any) => a.priority - b.priority).slice(0, 3).map((item: any) => item.title).join("; ")}.`
        : "",
      (content.touchpoints || []).filter((entry: any) => entry.state === "weak" || entry.state === "missing").length
        ? `Weakest touchpoints: ${(content.touchpoints || []).filter((entry: any) => entry.state === "weak" || entry.state === "missing").map((entry: any) => entry.label).join(", ")}.`
        : "",
    ].filter(Boolean).join("\n\n");
    return {
      ...empty,
      brand_name: audit.brand_name || "",
      target_url: publicUrl(audit.target_url),
      social_url: publicUrl(audit.social_url),
      focus_area: str(focus, PROPOSAL_FOCUS_MAX) || `Acting on the brand audit for ${audit.brand_name}.`,
      prospect_id: audit.prospect_id || null,
      audit_id: audit.id,
    };
  }

  const fromProspect = uuid(body.from_prospect_id);
  if (fromProspect) {
    const prospect = await glashMaybeOne<any>(`select * from public.deal_prospects where id=$1`, [fromProspect]);
    if (!prospect) return { error: "That prospect is no longer on the checklist.", status: 404 } as const;
    // A checklist entry that came from the directory argues from its research,
    // with the team's corrections applied, plus whatever the team has noted.
    const researched = await glashMaybeOne<any>(`select * from public.prospect_companies where prospect_id=$1 limit 1`, [prospect.id]);
    const notes = [prospect.next_action || "", prospect.notes || ""].map((value) => String(value || "").trim()).filter(Boolean).join("\n\n");
    const focus = researched
      ? [researchFocus(applyResearchOverrides(researched, prospect.research_overrides)), notes ? `Our notes: ${notes}` : ""].filter(Boolean).join("\n\n")
      : notes || String(prospect.research_brief || "").trim().slice(0, 900);
    return {
      ...empty,
      brand_name: prospect.company_name || prospect.display_name || "",
      target_url: publicUrl(prospect.website),
      social_url: publicUrl(prospect.social_url),
      focus_area: str(focus, PROPOSAL_FOCUS_MAX) || `Brand and communication work for ${prospect.company_name || prospect.display_name}.`,
      recipient_email: str(firstContactableEmail([prospect.email]), 320),
      prospect_id: prospect.id,
    };
  }

  return empty;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * The first email on the company's details page, ready to carry this proposal.
 * The company is the one the proposal's prospect came from, or failing that the
 * one on the proposal's web address.
 */
async function researchedFirstEmail(proposal: { prospect_id: string | null; target_url: string | null }) {
  const domain = (() => { try { return new URL(String(proposal.target_url || "")).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } })();
  const company = await glashMaybeOne<any>(
    `select * from public.prospect_companies
      where ($1::uuid is not null and prospect_id = $1::uuid) or ($2 <> '' and lower(domain) = $2)
      order by (prospect_id is not distinct from $1::uuid) desc
      limit 1`,
    [proposal.prospect_id || null, domain],
  ).catch(() => null);
  if (!company) return null;
  const checklist = company.prospect_id
    ? await glashMaybeOne<any>(`select research_overrides from public.deal_prospects where id=$1`, [company.prospect_id]).catch(() => null)
    : null;
  const research = applyResearchOverrides(company, checklist?.research_overrides);
  const message = firstEmailAsProposalMessage(research.outreach_email);
  if (!message) return null;
  return { message, subject: cleanCopy(String(research.outreach_subject || "")).trim() };
}

export async function GET(req: NextRequest) {
  const resource = str(req.nextUrl.searchParams.get("resource"), 40) || "overview";
  const permission = resource === "proposals" || resource === "proposal_visits" ? "deals.proposals" : resource === "audits" ? "deals.audits"
    : resource === "prospects" || resource === "pipeline" || resource === "pipeline_detail" ? "deals.prospects" : "deals";
  const { denied } = await requireAdmin(req, permission);
  if (denied) return denied;
  try {
    if (resource === "proposals") {
      // The checklist rides along so a proposal can be raised from a prospect
      // already researched rather than retyping what Deals already knows. Only
      // the fields the create form fills, and only prospects still in play.
      const [proposals, events, funnel, prospects] = await Promise.all([
        signedProposalRows(),
        glashQuery<any>(`select * from public.deal_proposal_events order by created_at desc limit 400`),
        glashQuery<any>(`select stage, count(*)::int total, coalesce(sum(deal_value),0)::float value
                           from public.deal_proposals where stage <> 'archived' group by stage`),
        glashQuery<any>(`select id, display_name, company_name, category, status, website, social_url, email, phone,
                                location, notes, next_action, research_brief, follow_up_at
                           from public.deal_prospects
                          where status <> 'not_relevant'
                          order by display_name asc limit 500`),
      ]);
      return NextResponse.json({ ok: true, proposals, events, funnel, prospects, scheduled: await listScheduledProposalSends() });
    }
    // Every opening of a proposal: device, place, reading time and depth.
    if (resource === "proposal_visits") {
      const id = uuid(req.nextUrl.searchParams.get("id"));
      if (!id) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      return NextResponse.json({ ok: true, visits: await listProposalVisits(id) });
    }
    if (resource === "audits") {
      const audits = await glashQuery<any>(`select * from public.deal_brand_audits order by updated_at desc limit 200`);
      return NextResponse.json({ ok: true, audits });
    }
    if (resource === "pipeline_detail") {
      const id = uuid(req.nextUrl.searchParams.get("id"));
      const detail = id ? await buildPipelineDetail(id) : null;
      if (!detail) return NextResponse.json({ ok: false, error: "Prospect not found." }, { status: 404 });
      return NextResponse.json({ ok: true, detail });
    }
    if (resource === "pipeline") {
      const pipeline = await buildPipeline();
      return NextResponse.json({ ok: true, pipeline });
    }
    if (resource === "prospects") {
      // Each entry carries the directory record its research came from, if any,
      // with the headline figures its row shows before the details are opened.
      const prospects = await glashQuery<any>(`
        select p.*, r.id research_company_id, to_jsonb(r) research_summary,
               coalesce(pr.sent_count, 0) proposals_sent,
               coalesce(pr.draft_count, 0) proposals_drafted,
               pr.last_sent_at proposal_last_sent_at,
               pr.last_stage proposal_stage
          from public.deal_prospects p
          -- What has already gone out to this prospect. A prospect can carry
          -- more than one proposal, so these are counts rather than a flag:
          -- a second one being drafted does not undo the first being sent.
          left join lateral (
            select count(*) filter (where d.sent_at is not null)::int sent_count,
                   count(*) filter (where d.sent_at is null and d.status <> 'archived')::int draft_count,
                   max(d.last_sent_at) last_sent_at,
                   (array_agg(d.stage order by d.sent_at desc nulls last))[1] last_stage
              from public.deal_proposals d
             where d.prospect_id = p.id
          ) pr on true
          left join lateral (
            select c.id, c.deal_score, c.priority, c.activity_status, c.website_status, c.website_score, c.issues,
                   c.is_public, c.stock_exchanges, c.ticker, c.industry, c.city, coalesce(c.hq_country, c.country) country,
                   c.founded_year, c.employee_count, c.domain, c.enriched_at
              from public.prospect_companies c
             where c.prospect_id = p.id
             limit 1
          ) r on true
         order by p.follow_up_at asc nulls last, p.updated_at desc limit 500`);
      return NextResponse.json({ ok: true, prospects });
    }
    const metrics = await glashMaybeOne<any>(`select
      (select count(*)::int from public.deal_proposals where status not in ('archived')) proposals,
      (select count(*)::int from public.deal_brand_audits where status not in ('archived')) audits,
      (select count(*)::int from public.deal_prospects where status not in ('converted','not_relevant')) checklist,
      (select count(*)::int from public.deal_prospects where follow_up_at <= now() and status in ('ready','contacted','follow_up')) due_follow_ups,
      (select count(*)::int from public.prospect_companies where enrichment_status = 'enriched') generated_companies,
      (select count(*)::int from public.prospect_country_norms) country_norms`);
    return NextResponse.json({ ok: true, metrics: metrics || {} });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Could not load Deals." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = str(body.action, 50);
  const permission = action.includes("proposal") ? "deals.proposals" : action.includes("audit") ? "deals.audits" : "deals.prospects";
  const { session, denied } = await requireAdmin(req, permission);
  if (denied || !session) return denied || NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    if (action === "preview_proposal") {
      // Everything a proposal would be written from, returned for the team to
      // read and correct before anything is generated.
      const seed = await proposalSeed(body);
      if ("error" in seed) return NextResponse.json({ ok: false, error: seed.error }, { status: seed.status });
      return NextResponse.json({ ok: true, seed: { ...seed, focus_max: PROPOSAL_FOCUS_MAX } });
    }

    /**
     * Turn a pasted brief into the fields of the create form.
     *
     * Nothing is written here: the brief is read and handed back, and the
     * person sees every field filled in before they generate anything. A
     * reader that gets the sector slightly wrong is then a two second edit
     * rather than a proposal addressed to the wrong kind of business.
     */
    if (action === "read_brief") {
      const text = str(body.text, 6_000);
      if (text.length < 12) {
        return NextResponse.json({ ok: false, error: "Paste the brief first. One line with the company, their link and what we would do for them is enough." }, { status: 400 });
      }
      if (!checkIntelligenceRateLimit(`deal-brief:${session.email}`, 60, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Brief reading limit reached. Please wait before trying again." }, { status: 429 });
      }

      const parsed = parseProposalBrief(text);
      const read = await readProposalBrief({ text, parsed });
      const fields = {
        brand_name: read.brand_name,
        target_url: parsed.target_url,
        social_url: parsed.social_url,
        recipient_email: parsed.recipient_email,
        title: read.title,
        focus_area: read.focus_area.slice(0, PROPOSAL_FOCUS_MAX),
      };
      // What a person still has to supply before this can be generated. The
      // form says so rather than failing at the generate step.
      const missing: string[] = [];
      if (!fields.brand_name) missing.push("brand name");
      if (!fields.target_url && !fields.social_url) missing.push("website or social link");
      if (!fields.focus_area) missing.push("what we would work on");

      return NextResponse.json({
        ok: true,
        fields,
        detected: { location: read.location, sector: read.sector, opportunity: parsed.opportunity, solution: parsed.solution },
        missing,
      });
    }

    if (action === "generate_proposal" || action === "regenerate_proposal") {
      /**
       * Writing a proposal again, from a brief that replaces the last one.
       *
       * The same path as writing the first, deliberately: a regenerated
       * proposal that went through a shorter route would be a second kind of
       * proposal with its own faults. The one thing kept is the identity. The
       * row and its public token survive, so a link already given to somebody
       * still opens, and the view history stays attached to the company
       * rather than starting again at zero.
       */
      const regenerateId = action === "regenerate_proposal" ? uuid(body.id) : "";
      if (action === "regenerate_proposal" && !regenerateId) {
        return NextResponse.json({ ok: false, error: "Which proposal should be rewritten?" }, { status: 400 });
      }
      if (!checkIntelligenceRateLimit(`deal-proposal:${session.email}`, 12, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Proposal research limit reached. Please wait before generating another." }, { status: 429 });
      }
      // A proposal can be raised from four places, and only the create form
      // supplies every field by hand. From a directory company, a brand audit
      // or a checklist entry we already know the brand, the site and what the
      // work is about, so the seed is read off that record instead of retyped.
      const seed = await proposalSeed(body);
      if ("error" in seed) return NextResponse.json({ ok: false, error: seed.error }, { status: seed.status });

      const brandName = str(body.brand_name, 180) || seed.brand_name;
      const targetUrl = publicUrl(body.target_url) || seed.target_url;
      const socialUrl = publicUrl(body.social_url) || seed.social_url;
      const focusArea = str(body.focus_area, PROPOSAL_FOCUS_MAX) || seed.focus_area;
      if (!brandName || !focusArea || (!targetUrl && !socialUrl)) {
        return NextResponse.json({ ok: false, error: "Brand name, work focus, and a website or social link are required." }, { status: 400 });
      }
      /**
       * A proposal about a company from the register waits for its research.
       *
       * Writing one from an unresearched record produces a document with
       * nothing behind it: a brief that repeats the register, a website
       * nobody confirmed, and findings invented to fill the slides. Bestest
       * OU reached the proposals list exactly that way.
       *
       * A proposal typed in by hand is not caught by this, and should not
       * be. When somebody writes the brief themselves they are supplying the
       * research, and the gate is there for the records that claim to have
       * been researched and have not.
       *
       * Rewriting an existing proposal is also left alone: the brief is
       * being replaced by a person, which is the same case.
       */
      if (!regenerateId) {
        const linkedProspect = uuid(body.prospect_id) || seed.prospect_id;
        if (linkedProspect) {
          const research = await glashMaybeOne<{ company_name: string; enriched_at: string | null; enrichment_status: string | null }>(
            `select company_name, enriched_at::text, enrichment_status
               from public.prospect_companies where prospect_id = $1::uuid`,
            [linkedProspect],
          );
          if (research && (!research.enriched_at || research.enrichment_status !== "enriched")) {
            return NextResponse.json({
              ok: false,
              error: `${research.company_name || brandName} has not finished being researched, so a proposal written now would have nothing behind it. It is in the research queue.`,
            }, { status: 409 });
          }
        }
      }

      // The link is kept so the prospect card, the proposal, the audit and that
      // person's chat tag all point at the same deal.
      const prospectId = uuid(body.prospect_id) || seed.prospect_id;
      const prospect = prospectId
        ? await glashMaybeOne<any>(`select id, display_name, company_name, status from public.deal_prospects where id=$1`, [prospectId])
        : null;
      if (prospectId && !prospect) {
        return NextResponse.json({ ok: false, error: "That prospect is no longer on the checklist." }, { status: 400 });
      }

      const { research, note: researchNote } = await readSiteIfAllowed(targetUrl);
      const query = `${brandName} ${focusArea} market statistics report`;
      const marketSources = await searchOpenWeb(query, 8);
      // A focus area can contain a full research brief. It belongs in the AI
      // context, not verbatim in the proposal name. The generated deck supplies
      // the concise engagement title when the sender has not written one.
      const requestedTitle = str(body.title, 240);
      const generationTitle = requestedTitle || `${brandName} project proposal`;
      // What the person raising the proposal wants to recommend, in their own
      // words. It carries the same weight as the research: they have usually
      // spoken to the client, and the model has not.
      const recommendations = str(body.recommendations, PROPOSAL_FOCUS_MAX);

      // Standard deck or Christmas offer. The Christmas deck is written out in
      // full in proposal-deck.ts rather than generated: its discount tiers are
      // a commercial commitment and a model must never be in a position to
      // reword or round one. The team edits it in the normal editor afterwards.
      const kind = proposalKind(body.kind);

      const [content, deck] = kind === "xmas"
        ? [
          await buildDealProposalContent({ brandName, focusArea, recommendations, targetUrl, socialUrl, research, marketSources }),
          emptyDeck(brandName, focusArea, generationTitle, "xmas"),
        ] as const
        : await Promise.all([
          buildDealProposalContent({ brandName, focusArea, recommendations, targetUrl, socialUrl, research, marketSources }),
          buildProposalDeck({ brandName, focusArea, recommendations, targetUrl, socialUrl, title: generationTitle, research, marketSources }),
        ]);
      // The process table's five steps are how we work; its first and last
      // columns are this client's problem and this client's payoff. They are
      // written from the deck's own argument, so they cannot fall back to a
      // stock list a reader may have seen in somebody else's proposal.
      // A Christmas deck's two outer columns are the items we produce and what
      // the client gains from them, both already written. Only the standard
      // deck needs them argued from the research.
      const columns = kind === "xmas"
        ? null
        : await writeProcessColumns({ brandName, focusArea, recommendations, deck }).catch(() => null);
      if (columns) {
        deck.process.problems = columns.problems;
        deck.process.payoff = columns.payoff;
      }

      const title = requestedTitle || str(deck.cover.title, 240) || generationTitle;
      const sources = [
        ...(research?.sources || []).map((url) => ({ title: `${brandName} public website`, url, kind: "website" })),
        ...marketSources.map((source) => ({ title: source.title, url: source.url, kind: "market" })),
      ];
      const coverPath = str(body.cover_storage_path, 600);
      if (coverPath && !coverPath.startsWith("proposals/")) {
        return NextResponse.json({ ok: false, error: "Invalid proposal cover path." }, { status: 400 });
      }
      const proposal = regenerateId
        ? await glashMaybeOne<any>(
          `update public.deal_proposals set
             brand_name=$2, target_url=$3, social_url=$4,
             recipient_email=coalesce(nullif($5,''), recipient_email),
             focus_area=$6, title=$7, status='ready', stage='ready',
             cover_storage_path=coalesce($8, cover_storage_path),
             cover_mime_type=case when $8 is null then cover_mime_type else $9 end,
             content=$10::jsonb, deck=$11::jsonb, sources=$12::jsonb,
             recommendations=$13, kind=$14, updated_by=$15, updated_at=now()
           where id=$1::uuid
           returning *`,
          [regenerateId, brandName, targetUrl || null, socialUrl || null,
           str(body.recipient_email, 320).toLowerCase(), focusArea, title,
           coverPath || null, coverPath ? "image/webp" : null,
           JSON.stringify(content), JSON.stringify(deck), JSON.stringify(sources),
           recommendations || null, kind, session.email],
        )
        : await glashMaybeOne<any>(
          `insert into public.deal_proposals
            (brand_name,target_url,social_url,recipient_email,focus_area,title,status,stage,cover_storage_path,cover_mime_type,content,deck,sources,email_subject,owner_email,created_by,updated_by,prospect_id,audit_id,recommendations,kind)
           values ($1,$2,$3,$4,$5,$6,'ready','ready',$7,$8,$9,$10,$11,$12,$13,$13,$13,$14,$15,$16,$17)
           returning *`,
          [brandName, targetUrl || null, socialUrl || null, str(body.recipient_email, 320).toLowerCase() || seed.recipient_email || null, focusArea, title, coverPath || null, coverPath ? "image/webp" : null, JSON.stringify(content), JSON.stringify(deck), JSON.stringify(sources), `A proposal for ${friendlyCompanyName(brandName)}`, session.email, prospect?.id || null, seed.audit_id, recommendations || null, kind],
        );
      if (regenerateId && !proposal) {
        return NextResponse.json({ ok: false, error: "That proposal no longer exists." }, { status: 404 });
      }
      if (proposal?.id) {
        await recordProposalEvent({
          proposalId: proposal.id,
          type: regenerateId ? "note" : "created",
          actor: session.email,
          detail: regenerateId ? `Rewritten from a new brief: ${title}` : (prospect ? `${title} (from the checklist entry for ${prospect.display_name})` : title),
        });
      }
      // The link preview is drawn from the deck that was just written, so it
      // is asked for now rather than when a crawler is waiting on it.
      if (proposal?.public_token) after(() => warmProposalPreview(proposal.public_token));
      // A prospect we have written a proposal for is no longer one to research.
      if (prospect && ["to_research", "ready"].includes(prospect.status)) {
        await glashQuery(`update public.deal_prospects set status='contacted', updated_by=$2, updated_at=now() where id=$1`, [prospect.id, session.email]);
      }
      await logActivity({ action: "deals.proposal.generate", page: "deals/proposals", resource_type: "deal_proposal", resource_id: proposal?.id, resource_label: title, metadata: { source_count: sources.length } });
      // The proposal exists either way. A site that would not let us read it
      // is reported as a note beside the finished proposal, not as a failure.
      return NextResponse.json({ ok: true, proposal, notice: researchNote || undefined }, { status: 201 });
    }

    if (action === "save_proposal") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ ok: false, error: "Proposal is invalid." }, { status: 400 });
      const existing = await glashMaybeOne<any>(`select * from public.deal_proposals where id=$1`, [id]);
      if (!existing) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      const title = str(body.title, 240) || existing.title;
      const focusArea = str(body.focus_area, PROPOSAL_FOCUS_MAX) || existing.focus_area;
      const content = proposalContent(body.content) || existing.content;
      const deck: ProposalDeck = normalizeDeck(body.deck ?? existing.deck, { brandName: existing.brand_name, focusArea, title, kind: proposalKind(existing.kind) });
      const updated = await glashMaybeOne<any>(
        `update public.deal_proposals
            set title=$2, recipient_email=nullif($3,''), focus_area=$4,
                content=$5, deck=$6,
                deal_value=nullif($7,'')::numeric, expected_close_on=nullif($8,'')::date, client_note=nullif($9,''),
                status=case when status='draft' then 'ready' else status end,
                stage=case when stage='draft' then 'ready' else stage end,
                updated_by=$10, updated_at=now()
          where id=$1 returning *`,
        [
          id, title, str(body.recipient_email, 320).toLowerCase(), focusArea,
          JSON.stringify(content), JSON.stringify(deck),
          str(body.deal_value, 20), str(body.expected_close_on, 20), str(body.client_note, 2000),
          session.email,
        ],
      );
      await recordProposalEvent({ proposalId: id, type: "edited", actor: session.email, detail: title });
      // An edited cover changes the card, so it is redrawn rather than left
      // showing the previous wording until the cache turns over.
      if (updated?.public_token) after(() => warmProposalPreview(updated.public_token));
      return NextResponse.json({ ok: true, proposal: updated });
    }

    if (action === "rewrite_proposal_field") {
      const id = uuid(body.id);
      const fieldPath = str(body.field_path, 120);
      const spec = proposalRewriteSpec(fieldPath);
      const proposal = id ? await glashMaybeOne<any>(`select * from public.deal_proposals where id=$1`, [id]) : null;
      if (!proposal) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      if (!spec) return NextResponse.json({ ok: false, error: "That proposal field cannot be rewritten." }, { status: 400 });
      if (!checkIntelligenceRateLimit(`deal-proposal-field:${session.email}`, 80, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Field rewrite limit reached. Please wait before trying again." }, { status: 429 });
      }

      // The browser sends the current editor draft because its last keystroke
      // may still be inside the autosave debounce. It is normalised before it
      // becomes model context, and only the requested string is returned.
      const title = str(body.title, 240) || proposal.title;
      const focusArea = str(body.focus_area, PROPOSAL_FOCUS_MAX) || proposal.focus_area;
      const deck = normalizeDeck(body.deck ?? proposal.deck, { brandName: proposal.brand_name, focusArea, title, kind: proposalKind(proposal.kind) });
      const value = await rewriteProposalField({
        brandName: proposal.brand_name,
        focusArea,
        recommendations: proposal.recommendations || "",
        title,
        fieldPath,
        currentValue: str(body.current_value, spec.maxCharacters),
        deck,
      });
      return NextResponse.json({ ok: true, value });
    }

    if (action === "set_proposal_stage") {
      const id = uuid(body.id);
      const stage = stageValue(body.stage);
      if (!id || !stage) return NextResponse.json({ ok: false, error: "Choose a valid funnel stage." }, { status: 400 });
      const updated = await glashMaybeOne<any>(
        `update public.deal_proposals
            set stage=$2, status=$3, lost_reason=case when $2='lost' then nullif($4,'') else null end,
                updated_by=$5, updated_at=now()
          where id=$1 returning *`,
        [id, stage, statusForStage(stage), str(body.lost_reason, 600), session.email],
      );
      if (!updated) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      await recordProposalEvent({ proposalId: id, type: "stage_changed", actor: session.email, detail: stage, metadata: { lost_reason: str(body.lost_reason, 600) } });
      await logActivity({ action: "deals.proposal.stage", page: "deals/proposals", resource_type: "deal_proposal", resource_id: id, resource_label: updated.title, metadata: { stage } });
      return NextResponse.json({ ok: true, proposal: updated });
    }

    if (action === "add_proposal_note") {
      const id = uuid(body.id);
      const note = str(body.note, 2000);
      if (!id || !note) return NextResponse.json({ ok: false, error: "Write a note before saving it." }, { status: 400 });
      await recordProposalEvent({ proposalId: id, type: "note", actor: session.email, detail: note });
      return NextResponse.json({ ok: true });
    }

    /**
     * Removing one proposal, or several that were ticked together.
     *
     * Both go through the same archive-then-delete as the prospect checklist,
     * which the single delete did not do before: a proposal removed by hand
     * was simply gone, with its brief, its recipients and its send history.
     */
    if (action === "delete_proposal" || action === "delete_proposals") {
      const requested = action === "delete_proposals"
        ? (Array.isArray(body.ids) ? body.ids : [])
        : [body.id];
      const ids = Array.from(new Set(requested.map((value: unknown) => uuid(value)).filter(Boolean))) as string[];
      if (!ids.length) return NextResponse.json({ ok: false, error: "Invalid proposal." }, { status: 400 });
      // A bound on one request, so a malformed caller cannot ask to empty the
      // table in a single call.
      if (ids.length > 200) {
        return NextResponse.json({ ok: false, error: "Too many proposals in one request. Remove up to 200 at a time." }, { status: 400 });
      }

      try {
        await archiveRecords({
          table: "deal_proposals",
          ids,
          actor: session.email,
          reason: action === "delete_proposals" ? "Removed from the proposals list, several at once" : "Removed from the proposals list",
          labelColumns: ["brand_name", "title", "recipient_email"],
          // These three cascade away with the proposal, so they are copied
          // with it. Without this, deleting a proposal destroys the record of
          // who opened it and when it was sent, which is the history somebody
          // comes looking for.
          related: [
            { table: "deal_proposal_events", column: "proposal_id" },
            { table: "deal_proposal_views", column: "proposal_id" },
            { table: "deal_scheduled_sends", column: "proposal_id" },
          ],
        });
      } catch {
        // Deleting what we failed to keep a copy of is the one outcome worth
        // refusing outright.
        return NextResponse.json({ ok: false, error: "These could not be archived, so nothing was removed. Try again." }, { status: 500 });
      }

      const result = await glashQuery<{ id: string }>(
        `delete from public.deal_proposals where id = any($1::uuid[]) returning id`,
        [ids],
      );
      for (const row of result) {
        await logActivity({ action: "deals.proposal.delete", page: "deals/proposals", resource_type: "deal_proposal", resource_id: row.id });
      }
      return NextResponse.json({ ok: true, removed: result.length, ids: result.map((row) => row.id) });
    }

    // A call, WhatsApp exchange, reply or meeting, written onto the prospect's
    // timeline so the next person picking the deal up knows what was said.
    if (action === "log_conversation") {
      const id = uuid(body.id);
      const prospect = id ? await glashMaybeOne<{ id: string }>(`select id from public.deal_prospects where id=$1`, [id]) : null;
      if (!prospect) return NextResponse.json({ ok: false, error: "Prospect not found." }, { status: 404 });
      const channel = CONVERSATION_CHANNELS.find((entry) => entry.key === body.channel) || CONVERSATION_CHANNELS[CONVERSATION_CHANNELS.length - 1];
      const summary = cleanCopy(str(body.summary, 2000)).trim();
      if (!summary) return NextResponse.json({ ok: false, error: "Write what was said." }, { status: 400 });
      const direction = body.direction === "inbound" ? "inbound" : "outbound";
      const at = (() => { const value = new Date(String(body.occurred_at || "")); return Number.isNaN(value.getTime()) || value.getTime() > Date.now() + 60_000 ? new Date() : value; })();
      const title = `${channel.label}${direction === "inbound" ? " from the client" : " with the client"}`;
      await glashQuery(
        `insert into public.deal_prospect_events (prospect_id, stage, event_type, detail, source, actor, metadata, occurred_at)
         values ($1, null, $2, $3, 'conversation', $4, $5::jsonb, $6)`,
        [id, title, summary, session.email, JSON.stringify({ channel: channel.key, direction }), at.toISOString()],
      );
      await glashQuery(`update public.deal_prospects set updated_at = now() where id = $1`, [id]);
      return NextResponse.json({ ok: true, detail: await buildPipelineDetail(id!) });
    }

    if (action === "draft_proposal_message") {
      const id = uuid(body.id);
      const proposal = id ? await glashMaybeOne<any>(`select * from public.deal_proposals where id=$1`, [id]) : null;
      if (!proposal) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      const recommended = body.style === "recommended";
      // Both styles are written from the proposal itself. The email research
      // wrote for this company was composed before the proposal existed, so it
      // argues the site rather than the offer and gives the reader nothing to
      // act on; it is kept only for when the model cannot be reached.
      if (!checkIntelligenceRateLimit(`deal-proposal-message:${session.email}`, 30, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Draft limit reached. Please wait before generating another." }, { status: 429 });
      }
      const deck = normalizeDeck(proposal.deck, { brandName: proposal.brand_name, focusArea: proposal.focus_area, title: proposal.title, kind: proposalKind(proposal.kind) });
      const input = { brandName: proposal.brand_name, focusArea: proposal.focus_area, deck };
      const drafted = recommended ? await buildStraightforwardProposalEmail(input) : await buildProposalEmail(input);
      if (!drafted.message.trim()) {
        const firstEmail = await researchedFirstEmail(proposal);
        if (firstEmail) return NextResponse.json({ ok: true, ...firstEmail, source: "research" });
      }
      return NextResponse.json({ ok: true, message: drafted.message, subject: drafted.subject, source: "written" });
    }

    // Every way in that is not email: their WhatsApp number and the social
    // accounts research found, each turned into a link that opens the
    // conversation with the message already written.
    if (action === "proposal_outreach") {
      const id = uuid(body.id);
      const proposal = id ? await glashMaybeOne<any>(`select * from public.deal_proposals where id=$1`, [id]) : null;
      if (!proposal) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });

      const domain = (() => { try { return new URL(String(proposal.target_url || "")).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } })();
      const phones: Array<{ phone: string; source: string }> = [];
      const socials: Array<{ url: string; platform: string | null; source: string }> = [];
      if (proposal.social_url) socials.push({ url: String(proposal.social_url), platform: null, source: "On the proposal" });

      let countryIso: string | null = null;
      if (proposal.prospect_id) {
        const prospect = await glashMaybeOne<{ social_url: string | null; phone: string | null; location: string | null }>(
          `select social_url, phone, location from public.deal_prospects where id=$1`,
          [proposal.prospect_id],
        );
        if (prospect?.phone) phones.push({ phone: prospect.phone, source: "Prospect checklist" });
        if (prospect?.social_url) socials.push({ url: prospect.social_url, platform: null, source: "Prospect checklist" });
      }

      const companies = await glashQuery<{ id: string; socials: any; phones: any; country: string | null; hq_country: string | null }>(
        `select id, socials, phones, country, hq_country from public.prospect_companies
          where ($1::uuid is not null and prospect_id = $1::uuid) or ($2 <> '' and lower(domain) = $2)
          limit 3`,
        [proposal.prospect_id || null, domain],
      ).catch(() => []);
      for (const company of companies) {
        countryIso ||= countryIsoFrom(company.hq_country || company.country, COUNTRIES);
        for (const entry of Array.isArray(company.phones) ? company.phones : []) {
          const phone = typeof entry === "string" ? entry : entry?.phone || entry?.number || "";
          if (phone) phones.push({ phone: String(phone), source: "Found by research" });
        }
        for (const entry of Array.isArray(company.socials) ? company.socials : []) {
          const url = typeof entry === "string" ? entry : entry?.url || "";
          if (url) socials.push({ url: String(url), platform: entry?.platform || null, source: "Found by research" });
        }
      }
      for (const company of companies) {
        const contacts = await glashQuery<{ full_name: string | null; job_title: string | null; phone: string | null; linkedin_url: string | null }>(
          `select full_name, job_title, phone, linkedin_url from public.prospect_company_contacts where company_id=$1 order by seniority`,
          [company.id],
        ).catch(() => []);
        for (const contact of contacts) {
          const who = [contact.full_name, contact.job_title].filter(Boolean).join(", ") || "Decision maker";
          if (contact.phone) phones.push({ phone: contact.phone, source: who });
          if (contact.linkedin_url) socials.push({ url: contact.linkedin_url, platform: "linkedin", source: who });
        }
      }

      const deck = normalizeDeck(proposal.deck, { brandName: proposal.brand_name, focusArea: proposal.focus_area, title: proposal.title, kind: proposalKind(proposal.kind) });
      const link = `${siteUrl()}/proposal/${proposal.public_token}`;
      // The sender can ask for it to be rewritten; the first open just uses
      // what is already on the proposal rather than spending a model call.
      const writeFresh = body.write === true;
      if (writeFresh && !checkIntelligenceRateLimit(`deal-proposal-dm:${session.email}`, 30, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Draft limit reached. Please wait before generating another." }, { status: 429 });
      }
      const written = writeFresh
        ? await buildProposalDirectMessage({ brandName: proposal.brand_name, focusArea: proposal.focus_area, deck, senderName: CDS_SENDER.name })
        : "";
      const message = outreachMessageWithLink(cleanCopy(str(body.message, 700)) || written, link);

      const channels: OutreachChannel[] = dedupeChannels([
        ...phones.map((entry) => whatsAppChannel({ phone: entry.phone, countryIso, source: entry.source, message })),
        ...socials.map((entry) => socialChannel({ url: entry.url, platform: entry.platform, source: entry.source })),
      ]);
      // The country is sent back so a number typed in the window can be read
      // the way it would be dialled there.
      return NextResponse.json({ ok: true, channels, message, link, countryIso, written: writeFresh });
    }

    // Every address on file for the company a proposal is for, so a send can
    // reach all of them: the proposal's own, the prospect's, and what research
    // found (general emails and decision-maker contacts).
    if (action === "proposal_recipients") {
      const id = uuid(body.id);
      const proposal = id ? await glashMaybeOne<any>(`select id, prospect_id, recipient_email, target_url from public.deal_proposals where id=$1`, [id]) : null;
      if (!proposal) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      const found = new Map<string, string>();
      const add = (email: unknown, label: string) => {
        const clean = String(email || "").trim().toLowerCase();
        if (EMAIL_PATTERN.test(clean) && !found.has(clean)) found.set(clean, label);
      };
      for (const entry of String(proposal.recipient_email || "").split(/[\s,;]+/)) add(entry, "Used before");
      const domain = (() => { try { return new URL(String(proposal.target_url || "")).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } })();
      // Where they are, so the send window can say whether it is their working day.
      const placeHints: { city: string | null; country: string | null; location: string | null; phones: string[]; domain: string | null } = {
        city: null, country: null, location: null, phones: [], domain: domain || null,
      };
      if (proposal.prospect_id) {
        const prospect = await glashMaybeOne<{ email: string | null; company_name: string | null; location: string | null; phone: string | null }>(`select email, company_name, location, phone from public.deal_prospects where id=$1`, [proposal.prospect_id]);
        add(prospect?.email, "Prospect checklist");
        placeHints.location = prospect?.location || null;
        if (prospect?.phone) placeHints.phones.push(prospect.phone);
      }
      const companies = await glashQuery<{ id: string; emails: any; city: string | null; country: string | null; hq_country: string | null; phones: any; domain: string | null }>(
        `select id, emails, city, country, hq_country, phones, domain from public.prospect_companies
          where ($1::uuid is not null and prospect_id = $1::uuid) or ($2 <> '' and lower(domain) = $2)
          limit 3`,
        [proposal.prospect_id || null, domain],
      ).catch(() => []);
      for (const company of companies) {
        placeHints.city ||= company.city;
        placeHints.country ||= company.hq_country || company.country;
        placeHints.domain ||= company.domain;
        for (const phone of Array.isArray(company.phones) ? company.phones : []) placeHints.phones.push(typeof phone === "string" ? phone : phone?.phone || phone?.number || "");
      }
      for (const company of companies) {
        const contacts = await glashQuery<{ email: string | null; full_name: string | null; job_title: string | null }>(
          `select email, full_name, job_title from public.prospect_company_contacts where company_id=$1 and email is not null order by seniority`,
          [company.id],
        ).catch(() => []);
        for (const contact of contacts) add(contact.email, [contact.full_name, contact.job_title].filter(Boolean).join(", ") || "Decision maker");
        for (const entry of Array.isArray(company.emails) ? company.emails : []) add(entry?.email, entry?.kind ? `Found by research (${String(entry.kind).replace(/_/g, " ")})` : "Found by research");
      }
      // The website and the social accounts ride along, so the send window
      // can search for an address without a second round trip and without
      // having to guess the company's domain from the one on the proposal.
      const companyForSearch = proposal.prospect_id
        ? await glashMaybeOne<any>(
          `select c.website, c.domain, c.socials, p.social_url, p.website as prospect_website
             from public.deal_prospects p
             left join public.prospect_companies c on c.prospect_id = p.id
            where p.id = $1`,
          [proposal.prospect_id],
        ).catch(() => null)
        : null;
      const socialLinks = [
        ...(Array.isArray(companyForSearch?.socials)
          ? companyForSearch.socials.map((entry: any) => String(entry?.url || "")).filter(Boolean)
          : []),
        String(companyForSearch?.social_url || ""),
      ].filter(Boolean).slice(0, 8);

      return NextResponse.json({
        ok: true,
        recipients: Array.from(found, ([email, label]) => ({ email, label })),
        clock: resolveCompanyClock(placeHints),
        website: companyForSearch?.website || companyForSearch?.prospect_website || proposal.target_url || null,
        socials: socialLinks,
      });
    }

    if (action === "send_proposal" || action === "resend_proposal") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      // The send itself lives in a library, so a proposal scheduled for the
      // hour a company is at work is sent by exactly the same code as one sent
      // by hand.
      const result = await sendProposalNow({
        proposalId: id,
        actor: session.email,
        resending: action === "resend_proposal",
        body: body as ProposalSendInput,
      });
      if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
      return NextResponse.json(result);
    }

    if (action === "schedule_proposal") {
      // Holding a proposal until the company opens. The message is stored as
      // approved, so editing the proposal afterwards does not change what was
      // already agreed to send.
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });
      const sendAt = new Date(str(body.send_at, 40));
      const result = await scheduleProposalSend({
        proposalId: id,
        sendAt,
        reason: str(body.reason, 300),
        actor: session.email,
        body: body as ProposalSendInput,
      });
      if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
      return NextResponse.json({ ok: true, scheduled: result.scheduled });
    }

    if (action === "cancel_scheduled_proposal") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ ok: false, error: "That scheduled send is no longer waiting." }, { status: 404 });
      const result = await cancelScheduledProposalSend({ id, actor: session.email });
      if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
      return NextResponse.json({ ok: true });
    }

    if (action === "generate_audit") {
      if (!checkIntelligenceRateLimit(`deal-audit:${session.email}`, 12, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Brand audit research limit reached. Please wait before generating another." }, { status: 429 });
      }
      const brandName = str(body.brand_name, 180);
      const targetUrl = publicUrl(body.target_url);
      const socialUrl = publicUrl(body.social_url);
      if (!brandName || !targetUrl) return NextResponse.json({ ok: false, error: "Brand name and a public website are required." }, { status: 400 });
      // Raised from a directory company or a checklist prospect, the audit keeps
      // both links so the pipeline can see it and the socials already researched
      // are judged instead of guessed at.
      const companyId = uuid(body.company_id);
      const company = companyId
        ? await glashMaybeOne<any>(`select id, prospect_id, socials from public.prospect_companies where id=$1`, [companyId])
        : null;
      const prospectId = uuid(body.prospect_id) || company?.prospect_id || null;
      const socials = auditSocials(company?.socials, socialUrl);

      const audited = await readSiteIfAllowed(targetUrl);
      if (!audited.research) {
        // Unlike a proposal, an audit is a judgement on the pages themselves.
        // Without them there is nothing to judge, and inventing a verdict is
        // exactly what today's work is removing from the product.
        return NextResponse.json({ ok: false, error: `${audited.note} An audit has to read the pages, so it cannot run on this site.` }, { status: 422 });
      }
      const research = audited.research;
      // Every platform is checked before the audit says anything about social,
      // including the ones the website links to itself, which this used to
      // ignore entirely. An absence is only reportable once it has been looked
      // for, so "no social presence" now arrives with the searches that found
      // none rather than as a conclusion drawn from silence.
      const sweep = await sweepSocialPresence({
        brandName,
        targetUrl,
        known: socials,
        siteLinks: research.socialLinks,
        pagesRead: research.sources.length,
      });
      const auditedSocials = auditSocials([...socials, ...sweep.found]);
      const brandConsistency = await inspectBrandIdentity(brandName, targetUrl, auditedSocials);
      const content = await buildDealBrandAudit({ brandName, targetUrl, socialUrl, research, socials: auditedSocials, brandConsistency, socialSweep: sweep });
      const overall = Math.round(content.scores.reduce((sum, item) => sum + item.score, 0) / Math.max(1, content.scores.length));
      const websiteSources = research.sources.map((url) => ({ title: `${brandName} public website`, url, kind: "website" }));
      const socialSources = auditedSocials.map((entry) => ({ title: `${brandName} ${entry.platform}`, url: entry.url, kind: "social" }));
      const sources = [...websiteSources, ...socialSources].filter((entry, index, list) => list.findIndex((candidate) => candidate.url === entry.url) === index);
      const audit = await glashMaybeOne<any>(
        `insert into public.deal_brand_audits (brand_name,target_url,social_url,status,overall_score,content,touchpoints,sources,created_by,updated_by,company_id,prospect_id)
         values ($1,$2,$3,'generated',$4,$5,$6,$7,$8,$8,$9,$10) returning *`,
        [brandName, targetUrl, socialUrl || null, overall, JSON.stringify(content), JSON.stringify(content.touchpoints || []), JSON.stringify(sources), session.email, company?.id || null, prospectId],
      );
      if (prospectId && audit?.id) {
        await recordProspectEvent({ prospectId, type: "Brand audit generated", detail: brandName, source: "audits", actor: session.email, metadata: { audit_id: audit.id, overall_score: overall } });
      }
      await logActivity({ action: "deals.audit.generate", page: "deals/brand-audits", resource_type: "deal_brand_audit", resource_id: audit?.id, resource_label: brandName, metadata: { source_count: sources.length, overall_score: overall } });
      return NextResponse.json({ ok: true, audit }, { status: 201 });
    }

    if (action === "refine_audit" || action === "save_audit" || action === "set_audit_share" || action === "delete_audit") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ ok: false, error: "Audit is invalid." }, { status: 400 });
      const existing = await glashMaybeOne<any>(`select * from public.deal_brand_audits where id=$1`, [id]);
      if (!existing) return NextResponse.json({ ok: false, error: "Audit not found." }, { status: 404 });

      if (action === "delete_audit") {
        await glashQuery(`delete from public.deal_brand_audits where id=$1`, [id]);
        await logActivity({ action: "deals.audit.delete", page: "deals/brand-audits", resource_type: "deal_brand_audit", resource_id: id, resource_label: existing.brand_name });
        return NextResponse.json({ ok: true });
      }

      // Turning the share off leaves the audit intact; the public link simply
      // stops resolving. Turning it on is what the pipeline reads as "shared".
      if (action === "set_audit_share") {
        const enabled = body.share_enabled !== false;
        const audit = await glashMaybeOne<any>(
          `update public.deal_brand_audits
              set share_enabled=$2,
                  last_shared_at=case when $2 then coalesce(last_shared_at, now()) else last_shared_at end,
                  updated_by=$3, updated_at=now()
            where id=$1 returning *`,
          [id, enabled, session.email],
        );
        if (enabled && existing.prospect_id && !existing.last_shared_at) {
          await recordProspectEvent({ prospectId: existing.prospect_id, stage: "audit_shared", type: "Brand audit link shared", detail: existing.brand_name, source: "audits", actor: session.email, metadata: { audit_id: id } });
        }
        return NextResponse.json({ ok: true, audit });
      }

      // Hand edits. The report is ours to correct, so the whole content object
      // is replaced with what the editor sends, touchpoints kept to our own list.
      if (action === "save_audit") {
        const incoming = (body.content && typeof body.content === "object" ? body.content : {}) as Partial<DealAuditContent>;
        const scores = Array.isArray(incoming.scores) ? incoming.scores.slice(0, 8) : existing.content?.scores || [];
        const known = new Map((Array.isArray(incoming.touchpoints) ? incoming.touchpoints : []).map((entry: any) => [String(entry?.key || ""), entry]));
        const touchpoints = AUDIT_TOUCHPOINTS.map((entry) => {
          const item = known.get(entry.key) || {};
          const state = String(item.state || "unknown");
          return {
            key: entry.key,
            label: entry.label,
            state: ["strong", "adequate", "weak", "missing", "unknown"].includes(state) ? state : "unknown",
            observation: str(item.observation, 1200),
            fix: str(item.fix, 1200) || entry.asks,
            evidence: Array.isArray(item.evidence) ? item.evidence.map((value: unknown) => str(value, 500)).filter(Boolean).slice(0, 4) : [],
          };
        });
        const content = { ...existing.content, ...incoming, touchpoints };
        const overall = Math.round(scores.reduce((sum: number, item: any) => sum + (Number(item?.score) || 0), 0) / Math.max(1, scores.length));
        const audit = await glashMaybeOne<any>(
          `update public.deal_brand_audits
              set brand_name=coalesce(nullif($2,''), brand_name), overall_score=$3, content=$4::jsonb,
                  touchpoints=$5::jsonb, status='reviewed', updated_by=$6, updated_at=now()
            where id=$1 returning *`,
          [id, str(body.brand_name, 180), overall, JSON.stringify(content), JSON.stringify(touchpoints), session.email],
        );
        return NextResponse.json({ ok: true, audit });
      }

      // Refine: re-research and rewrite against a written instruction, keeping
      // whatever still holds. The note steers the rewrite, it is never evidence.
      if (!checkIntelligenceRateLimit(`deal-audit:${session.email}`, 12, 60 * 60_000).allowed) {
        return NextResponse.json({ ok: false, error: "Brand audit research limit reached. Please wait before refining again." }, { status: 429 });
      }
      const refineNote = str(body.note, 1200);
      if (!refineNote) return NextResponse.json({ ok: false, error: "Say what should be reconsidered." }, { status: 400 });
      const refineRead = await readSiteIfAllowed(existing.target_url);
      if (!refineRead.research) {
        return NextResponse.json({ ok: false, error: `${refineRead.note} An audit has to read the pages, so it cannot be refined from the live site.` }, { status: 422 });
      }
      const research = refineRead.research;
      const company = existing.company_id
        ? await glashMaybeOne<any>(`select socials from public.prospect_companies where id=$1`, [existing.company_id])
        : null;
      const socials = auditSocials(company?.socials, existing.social_url || "");
      // A refine re-researches, so the platform sweep runs again too: a channel
      // opened since the first audit is picked up, and one that still does not
      // exist stays evidenced rather than inherited from the previous version.
      const sweep = await sweepSocialPresence({
        brandName: existing.brand_name,
        targetUrl: existing.target_url,
        known: socials,
        siteLinks: research.socialLinks,
        pagesRead: research.sources.length,
      });
      const auditedSocials = auditSocials([...socials, ...sweep.found]);
      const brandConsistency = await inspectBrandIdentity(existing.brand_name, existing.target_url, auditedSocials);
      const content = await buildDealBrandAudit({
        brandName: existing.brand_name,
        targetUrl: existing.target_url,
        socialUrl: existing.social_url || "",
        research,
        socials: auditedSocials,
        brandConsistency,
        socialSweep: sweep,
        refineNote,
        previous: existing.content || null,
      });
      const overall = Math.round(content.scores.reduce((sum, item) => sum + item.score, 0) / Math.max(1, content.scores.length));
      const websiteSources = research.sources.map((url) => ({ title: `${existing.brand_name} public website`, url, kind: "website" }));
      const socialSources = auditedSocials.map((entry) => ({ title: `${existing.brand_name} ${entry.platform}`, url: entry.url, kind: "social" }));
      const sources = [...websiteSources, ...socialSources].filter((entry, index, list) => list.findIndex((candidate) => candidate.url === entry.url) === index);
      const audit = await glashMaybeOne<any>(
        `update public.deal_brand_audits
            set overall_score=$2, content=$3::jsonb, touchpoints=$4::jsonb, sources=$5::jsonb,
                status='generated', refined_count=refined_count+1, updated_by=$6, updated_at=now()
          where id=$1 returning *`,
        [id, overall, JSON.stringify(content), JSON.stringify(content.touchpoints || []), JSON.stringify(sources), session.email],
      );
      await logActivity({ action: "deals.audit.refine", page: "deals/brand-audits", resource_type: "deal_brand_audit", resource_id: id, resource_label: existing.brand_name, metadata: { note: refineNote.slice(0, 200) } });
      return NextResponse.json({ ok: true, audit });
    }

    if (action === "save_prospect") {
      const id = uuid(body.id);
      const displayName = str(body.display_name, 180);
      const category = str(body.category, 40);
      const status = str(body.status, 40) || "to_research";
      const categories = ["potential_client", "investor", "influencer", "industry_leader"];
      const statuses = ["to_research", "ready", "contacted", "follow_up", "converted", "not_relevant"];
      if (!displayName || !categories.includes(category) || !statuses.includes(status)) {
        return NextResponse.json({ ok: false, error: "Name, category, or status is invalid." }, { status: 400 });
      }
      const values = [category, displayName, str(body.company_name, 180) || null, publicUrl(body.website) || null, publicUrl(body.social_url) || null, str(body.email, 320).toLowerCase() || null, str(body.phone, 60) || null, str(body.location, 180) || null, str(body.notes, 4000) || null, str(body.next_action, 1000) || null, str(body.follow_up_at, 40) || null, status, session.email, typeof body.research_brief === "string" ? str(body.research_brief, 40000) : null];
      const prospect = id
        ? await glashMaybeOne<any>(`update public.deal_prospects set category=$2,display_name=$3,company_name=$4,website=$5,social_url=$6,email=$7,phone=$8,location=$9,notes=$10,next_action=$11,follow_up_at=$12::timestamptz,status=$13,updated_by=$14,research_brief=coalesce($15, research_brief),updated_at=now() where id=$1 returning *`, [id, ...values])
        : await glashMaybeOne<any>(`insert into public.deal_prospects (category,display_name,company_name,website,social_url,email,phone,location,notes,next_action,follow_up_at,status,created_by,updated_by,research_brief) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12,$13,$13,$14) returning *`, values);
      await logActivity({ action: id ? "deals.prospect.update" : "deals.prospect.create", page: "deals/prospects", resource_type: "deal_prospect", resource_id: prospect?.id, resource_label: displayName, metadata: { category, status } });
      return NextResponse.json({ ok: true, prospect }, { status: id ? 200 : 201 });
    }

    if (action === "read_prospect_import") {
      // Reads only. The team sees every row and corrects it before a single
      // one is written, because an import that files a phone number as a
      // company name is found weeks later by somebody ringing it.
      const text = str(body.text, 400_000);
      if (!text.trim()) return NextResponse.json({ ok: false, error: "Paste the list, or choose a PDF." }, { status: 400 });
      const reading = parseProspectRows(text);
      const rows = dedupeProspects(reading.rows);
      return NextResponse.json({
        ok: true,
        reading: { ...reading, rows, duplicates: reading.rows.length - rows.length },
      });
    }

    if (action === "import_prospects") {
      const incoming = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
      if (!incoming.length) return NextResponse.json({ ok: false, error: "Nothing to import." }, { status: 400 });

      // A name already on the checklist is not added twice. Matched on the
      // name rather than the email, because one group's brands share an inbox
      // and they are still separate companies.
      const existing = await glashQuery<{ display_name: string }>(
        `select display_name from public.deal_prospects`,
      ).catch(() => []);
      const known = new Set((existing || []).map((row) => row.display_name.trim().toLowerCase()));

      const added: Array<Record<string, unknown>> = [];
      const skipped: Array<{ name: string; reason: string }> = [];

      for (const entry of incoming) {
        const row = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
        const displayName = str(row.display_name, 180);
        if (!displayName) { skipped.push({ name: "(no name)", reason: "No company name" }); continue; }
        if (known.has(displayName.trim().toLowerCase())) {
          skipped.push({ name: displayName, reason: "Already on the checklist" });
          continue;
        }
        known.add(displayName.trim().toLowerCase());

        const prospect = await glashMaybeOne<any>(
          `insert into public.deal_prospects
             (category,display_name,company_name,website,social_url,email,phone,location,notes,next_action,status,created_by,updated_by)
           values ('potential_client',$1,$2,$3,$4,$5,$6,$7,$8,$9,'to_research',$10,$10)
           returning *`,
          [
            displayName,
            str(row.company_name, 180) || null,
            publicUrl(row.website) || null,
            publicUrl(row.social_url) || null,
            str(row.email, 320).toLowerCase() || null,
            str(row.phone, 60) || null,
            str(row.location, 180) || null,
            str(row.notes, 4000) || null,
            str(row.next_action, 1000) || null,
            session.email,
          ],
        ).catch((error) => {
          console.error("[deals] prospect import row failed:", error instanceof Error ? error.message : error);
          return null;
        });

        if (prospect) added.push(prospect);
        else skipped.push({ name: displayName, reason: "Could not be saved" });
      }

      await logActivity({
        action: "deals.prospect.import",
        page: "deals/prospects",
        resource_type: "deal_prospect",
        resource_label: `${added.length} prospects imported`,
        metadata: { added: added.length, skipped: skipped.length },
      });
      return NextResponse.json({ ok: true, added, skipped }, { status: 201 });
    }

    if (action === "save_research_overrides") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ ok: false, error: "Invalid prospect." }, { status: 400 });
      const existing = await glashMaybeOne<any>(`select research_overrides, display_name from public.deal_prospects where id=$1`, [id]);
      if (!existing) return NextResponse.json({ ok: false, error: "That prospect is no longer on the checklist." }, { status: 404 });
      const overrides = mergeResearchOverrides(existing.research_overrides, body.changes);
      const prospect = await glashMaybeOne<any>(
        `update public.deal_prospects set research_overrides=$2::jsonb, updated_by=$3, updated_at=now() where id=$1 returning *`,
        [id, JSON.stringify(overrides), session.email],
      );
      await logActivity({
        action: "deals.prospect.research_edit",
        page: "deals/prospects",
        resource_type: "deal_prospect",
        resource_id: id,
        resource_label: existing.display_name,
        metadata: { fields: Object.keys((body.changes as Record<string, unknown>) || {}) },
      });
      return NextResponse.json({ ok: true, prospect, overrides });
    }

    /**
     * Removing one prospect or a selection of them.
     *
     * Both come through here so there is one definition of what deleting a
     * prospect means. Removing a row at a time was safe enough to do bluntly;
     * removing forty at once is not, and the research behind each of those
     * rows is hours of work that nothing else holds. So every row is copied
     * into the archive first, and the delete only happens if that copy
     * succeeded.
     */
    if (action === "delete_prospect" || action === "delete_prospects") {
      const requested = action === "delete_prospects"
        ? (Array.isArray(body.ids) ? body.ids : [])
        : [body.id];
      const ids = Array.from(new Set(requested.map((value: unknown) => uuid(value)).filter(Boolean))) as string[];
      if (!ids.length) return NextResponse.json({ ok: false, error: "Invalid prospect." }, { status: 400 });
      // A bound on one request, so a malformed caller cannot ask to empty the
      // table in a single call.
      if (ids.length > 200) {
        return NextResponse.json({ ok: false, error: "Too many prospects in one request. Remove up to 200 at a time." }, { status: 400 });
      }

      try {
        await archiveRecords({
          table: "deal_prospects",
          ids,
          actor: session.email,
          reason: action === "delete_prospects" ? "Removed from the prospect checklist, several at once" : "Removed from the prospect checklist",
          labelColumns: ["display_name", "company_name", "email"],
        });
      } catch {
        // Deleting what we failed to keep a copy of is the one outcome worth
        // refusing outright.
        return NextResponse.json({ ok: false, error: "These could not be archived, so nothing was removed. Try again." }, { status: 500 });
      }

      const result = await glashQuery<{ id: string }>(
        `delete from public.deal_prospects where id = any($1::uuid[]) returning id`,
        [ids],
      );
      for (const row of result) {
        await logActivity({ action: "deals.prospect.delete", page: "deals/prospects", resource_type: "deal_prospect", resource_id: row.id });
      }
      return NextResponse.json({ ok: true, removed: result.length, ids: result.map((row) => row.id) });
    }

    return NextResponse.json({ ok: false, error: "Unknown Deals action." }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Deals request failed." }, { status: 500 });
  }
}
