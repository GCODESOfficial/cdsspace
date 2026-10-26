/**
 * Everything known about one prospect, for the panel that opens from the
 * pipeline: how to reach them (every email, phone, person and social account
 * research or the checklist holds), the proposals raised for them, and the
 * conversation so far.
 *
 * The conversation is what can be proved: outreach and proposal emails we
 * sent (with their text where it was kept), when they opened a proposal, and
 * anything the team logged by hand, such as a call, a WhatsApp exchange or a
 * reply that came back to a personal inbox.
 */
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import type { PipelineContactDetail } from "@/lib/deal-pipeline-stages";
import { resolveCompanyClock } from "@/lib/business-hours";

export type { PipelineContactDetail } from "@/lib/deal-pipeline-stages";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The database hands back Date objects; the page wants ISO text. */
function iso(value: unknown): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
function isoOrNull(value: unknown) {
  return iso(value) || null;
}

/** Social accounts are stored under a few spellings; one label each. */
const PLATFORM_LABEL: Record<string, string> = {
  linkedin: "LinkedIn", facebook: "Facebook", instagram: "Instagram", x: "X", twitter: "X",
  tiktok: "TikTok", youtube: "YouTube", pinterest: "Pinterest", threads: "Threads", whatsapp: "WhatsApp",
};

function platformOf(url: string, declared?: string) {
  const key = String(declared || "").toLowerCase();
  if (PLATFORM_LABEL[key]) return PLATFORM_LABEL[key];
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    if (host.includes("linkedin")) return "LinkedIn";
    if (host.includes("facebook") || host === "fb.com") return "Facebook";
    if (host.includes("instagram")) return "Instagram";
    if (host === "x.com" || host.includes("twitter")) return "X";
    if (host.includes("tiktok")) return "TikTok";
    if (host.includes("youtube") || host === "youtu.be") return "YouTube";
    if (host.includes("wa.me") || host.includes("whatsapp")) return "WhatsApp";
    return host;
  } catch {
    return "Profile";
  }
}

function proposalEventLabel(type: string) {
  if (type === "sent") return "Proposal emailed";
  if (type === "viewed") return "Proposal opened by the client";
  if (type === "downloaded") return "Proposal downloaded by the client";
  if (type === "stage_changed") return "Proposal stage changed";
  if (type === "note") return "Proposal note";
  return "";
}

export async function buildPipelineDetail(prospectId: string): Promise<PipelineContactDetail | null> {
  const prospect = await glashMaybeOne<any>(
    `select id, display_name, company_name, email, phone, website, social_url, location, notes
       from public.deal_prospects where id = $1::uuid`,
    [prospectId],
  );
  if (!prospect) return null;

  const companies = await glashQuery<any>(
    `select id, company_name, website, domain, country, hq_country, city, industry, socials, emails, phones
       from public.prospect_companies where prospect_id = $1::uuid limit 3`,
    [prospectId],
  ).catch(() => []);
  const companyIds = companies.map((company) => company.id);

  const [contacts, proposals, events] = await Promise.all([
    companyIds.length
      ? glashQuery<any>(
        `select full_name, job_title, seniority, email, email_confidence, phone, linkedin_url
           from public.prospect_company_contacts where company_id = any($1::uuid[])
          order by seniority nulls last, full_name limit 20`,
        [companyIds],
      ).catch(() => [])
      : Promise.resolve([]),
    glashQuery<any>(
      `select id, title, stage, recipient_email, last_sent_at, first_viewed_at, last_viewed_at,
              view_count, send_count, deal_value, currency, created_at
         from public.deal_proposals
        where stage <> 'archived'
          and (prospect_id = $1::uuid or ($2 <> '' and position($2 in lower(coalesce(recipient_email, ''))) > 0))
        order by created_at desc limit 20`,
      [prospectId, String(prospect.email || "").trim().toLowerCase()],
    ).catch(() => []),
    glashQuery<any>(
      `select id::text, stage, event_type, detail, source, actor, metadata, occurred_at
         from public.deal_prospect_events
        where prospect_id = $1::uuid
        order by occurred_at desc limit 200`,
      [prospectId],
    ).catch(() => []),
  ]);

  // What the team added by hand. Read separately because it lives in its own
  // table, safe from the research pass that rewrites the company arrays.
  const added = await glashQuery<any>(
    `select id::text, kind, value, label, added_by
       from public.deal_prospect_contact_points
      where prospect_id = $1::uuid
      order by kind, created_at`,
    [prospectId],
  ).catch(() => []);
  const addedOf = (kind: string) => added.filter((entry: any) => entry.kind === kind);

  const proposalIds = proposals.map((proposal) => proposal.id);
  const proposalEvents = proposalIds.length
    ? await glashQuery<any>(
      `select proposal_id, event_type, actor, detail, created_at
         from public.deal_proposal_events
        where proposal_id = any($1::uuid[]) and event_type in ('sent', 'viewed', 'downloaded', 'note')
        order by created_at desc limit 200`,
      [proposalIds],
    ).catch(() => [])
    : [];

  // Emails: every address on file, once, with where it came from.
  const emails = new Map<string, string>();
  const addEmail = (value: unknown, label: string) => {
    const clean = String(value || "").trim().toLowerCase();
    if (EMAIL.test(clean) && !emails.has(clean)) emails.set(clean, label);
  };
  for (const entry of addedOf("email")) addEmail(entry.value, entry.label || "Added by the team");
  addEmail(prospect.email, "Checklist");
  for (const contact of contacts) addEmail(contact.email, [contact.full_name, contact.job_title].filter(Boolean).join(", ") || "Decision maker");
  for (const company of companies) {
    for (const entry of Array.isArray(company.emails) ? company.emails : []) {
      const value = typeof entry === "string" ? entry : entry?.email;
      addEmail(value, entry?.kind ? `Research (${String(entry.kind).replace(/_/g, " ")})` : "Research");
    }
  }
  for (const proposal of proposals) {
    for (const value of String(proposal.recipient_email || "").split(/[\s,;]+/)) addEmail(value, "Sent a proposal");
  }

  // Phones, the same way. Kept as typed, compared on digits.
  const phones = new Map<string, { phone: string; label: string }>();
  const addPhone = (value: unknown, label: string) => {
    const raw = String(value || "").trim();
    const digits = raw.replace(/[^\d+]/g, "");
    if (digits.replace(/\D/g, "").length < 6 || phones.has(digits)) return;
    phones.set(digits, { phone: raw, label });
  };
  for (const entry of addedOf("phone")) addPhone(entry.value, entry.label || "Added by the team");
  addPhone(prospect.phone, "Checklist");
  for (const contact of contacts) addPhone(contact.phone, contact.full_name || "Decision maker");
  for (const company of companies) {
    for (const entry of Array.isArray(company.phones) ? company.phones : []) {
      addPhone(typeof entry === "string" ? entry : entry?.phone || entry?.number, entry?.kind ? `Research (${entry.kind})` : "Research");
    }
  }

  // Social accounts, one per address.
  const socials = new Map<string, { platform: string; url: string }>();
  const addSocial = (value: unknown, declared?: string) => {
    const url = String(value || "").trim();
    if (!/^https?:\/\//i.test(url)) return;
    const key = url.replace(/\/+$/, "").toLowerCase();
    if (!socials.has(key)) socials.set(key, { platform: platformOf(url, declared), url });
  };
  for (const entry of addedOf("social")) addSocial(entry.value);
  addSocial(prospect.social_url);
  for (const company of companies) {
    for (const entry of Array.isArray(company.socials) ? company.socials : []) {
      addSocial(typeof entry === "string" ? entry : entry?.url, entry?.platform);
    }
  }

  const people = contacts
    .filter((contact) => contact.full_name)
    .map((contact) => ({
      name: String(contact.full_name),
      title: contact.job_title || null,
      email: contact.email || null,
      phone: contact.phone || null,
      linkedin: contact.linkedin_url || null,
    }));
  for (const person of people) if (person.linkedin) addSocial(person.linkedin, "linkedin");

  const titleOf = new Map(proposals.map((proposal) => [proposal.id, proposal.title]));
  const conversations: PipelineContactDetail["conversations"] = [];
  for (const event of events) {
    const meta = event.metadata && typeof event.metadata === "object" ? event.metadata : {};
    if (event.source === "conversation") {
      conversations.push({
        id: event.id, kind: "logged", channel: String(meta.channel || "note"),
        direction: meta.direction === "inbound" ? "inbound" : "outbound",
        title: event.event_type, body: event.detail || "", people: [], actor: event.actor || null, at: iso(event.occurred_at),
      });
    } else if (event.stage === "contacted" || /outreach|email/i.test(event.event_type)) {
      conversations.push({
        id: event.id, kind: "outreach", channel: "email", direction: "outbound",
        title: String(meta.subject || event.detail || event.event_type),
        body: String(meta.message || ""),
        people: Array.isArray(meta.recipients) ? meta.recipients.map(String) : [],
        actor: event.actor || null, at: iso(event.occurred_at),
      });
    }
  }
  // A client opening a deck five times in an afternoon is one moment in the
  // conversation, not five; opens and downloads are grouped per proposal per day.
  const grouped = new Map<string, { event: any; count: number }>();
  for (const event of proposalEvents) {
    if (!proposalEventLabel(event.event_type)) continue;
    const at = iso(event.created_at);
    const key = event.event_type === "viewed" || event.event_type === "downloaded"
      ? `${event.proposal_id}:${event.event_type}:${at.slice(0, 10)}`
      : `${event.proposal_id}:${event.event_type}:${at}`;
    const existing = grouped.get(key);
    if (existing) existing.count += 1;
    else grouped.set(key, { event, count: 1 });
  }
  for (const [key, { event, count }] of grouped) {
    const outbound = event.event_type === "sent" || event.event_type === "note";
    conversations.push({
      id: key,
      kind: "proposal", channel: "email", direction: outbound ? "outbound" : "inbound",
      title: `${event.event_type === "sent" && String(event.detail || "").startsWith("Resent") ? "Proposal emailed again" : proposalEventLabel(event.event_type)}${count > 1 ? ` (${count} times)` : ""}: ${titleOf.get(event.proposal_id) || "Proposal"}`,
      body: event.event_type === "note" ? String(event.detail || "") : "",
      // The To list is the part of the detail made of addresses; a resend
      // starts with the word "Resent", and CC or BCC parts say so.
      people: event.event_type === "sent"
        ? (String(event.detail || "").split(" · ").find((part) => part.includes("@") && !/^(CC|BCC)\b/.test(part)) || "").split(/,\s*/).filter(Boolean)
        : [],
      actor: outbound ? event.actor || null : null,
      at: iso(event.created_at),
    });
  }
  conversations.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  const company = companies[0] || null;
  return {
    clock: resolveCompanyClock({
      city: company?.city,
      country: company?.hq_country || company?.country,
      location: prospect.location,
      phones: Array.from(phones.values()).map((entry) => entry.phone),
      domain: company?.domain || company?.website || prospect.website,
    }),
    emails: Array.from(emails, ([email, label]) => ({ email, label })),
    phones: Array.from(phones.values()),
    socials: Array.from(socials.values()),
    people,
    addedContacts: added.map((entry: any) => ({
      id: String(entry.id),
      kind: entry.kind,
      value: String(entry.value),
      label: entry.label || null,
      added_by: entry.added_by || null,
    })),
    // The checklist's own location already reads as an address; research
    // only fills in when it is missing.
    location: prospect.location || [company?.city, company?.country].filter(Boolean).join(", ") || null,
    industry: company?.industry || null,
    notes: prospect.notes || null,
    proposals: proposals.map((proposal) => ({
      id: proposal.id,
      title: proposal.title,
      stage: proposal.stage,
      sent_at: isoOrNull(proposal.last_sent_at),
      first_viewed_at: isoOrNull(proposal.first_viewed_at),
      view_count: Number(proposal.view_count || 0),
      send_count: Number(proposal.send_count || 0),
      value: proposal.deal_value === null ? null : Number(proposal.deal_value),
      currency: proposal.currency || null,
      created_at: iso(proposal.created_at),
    })),
    conversations: conversations.slice(0, 120),
  };
}
