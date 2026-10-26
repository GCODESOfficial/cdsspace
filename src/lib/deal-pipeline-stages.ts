/**
 * The pipeline vocabulary, with no server imports, so the admin page can read
 * the same stage list the server derives from without pulling `pg` into the
 * browser bundle. The deriving logic lives in `deal-pipeline.ts`.
 */
export const PIPELINE_STAGES = [
  { key: "shortlisted", label: "Shortlisted", hint: "On the checklist, not yet contacted" },
  { key: "contacted", label: "Emailed", hint: "First outreach has gone out" },
  { key: "audit_shared", label: "Audit shared", hint: "A brand audit link is with them" },
  { key: "proposal_sent", label: "Proposal sent", hint: "The deck is with them" },
  { key: "proposal_viewed", label: "Proposal opened", hint: "They have read it" },
  { key: "meeting_scheduled", label: "Meeting booked", hint: "A consultation is in the diary" },
  { key: "invoice_sent", label: "Invoice sent", hint: "Billed, waiting on payment" },
  { key: "paid", label: "Paid", hint: "Money received" },
  { key: "project_started", label: "Project running", hint: "Work is under way" },
  { key: "project_completed", label: "Project delivered", hint: "Closed out" },
] as const;

export type PipelineStage = typeof PIPELINE_STAGES[number]["key"] | "lost";

export type PipelineEvent = {
  stage: PipelineStage | null;
  event_type: string;
  detail: string;
  source: string;
  occurred_at: string;
};

export type PipelineProspect = {
  id: string;
  display_name: string;
  company_name: string | null;
  email: string | null;
  website: string | null;
  category: string;
  status: string;
  next_action: string | null;
  follow_up_at: string | null;
  updated_at: string;
  stage: PipelineStage;
  stage_reached_at: string | null;
  /** Every stage proved so far, so a row can show progress rather than one dot. */
  reached: PipelineStage[];
  last_touch_at: string | null;
  /** Days since anything at all happened. Drives the "gone quiet" warning. */
  idle_days: number | null;
  /** The exact prospect-generation record this checklist entry came from. */
  company_id: string | null;
  proposal_id: string | null;
  audit_id: string | null;
  events: PipelineEvent[];
};

/**
 * Stages grouped into the levels a client moves through, for filtering the
 * pipeline without reading eleven stage cards.
 */
export const PIPELINE_LEVELS = [
  { key: "cold", label: "Cold leads", hint: "Shortlisted, not contacted", stages: ["shortlisted"] },
  { key: "engaged", label: "Engaged", hint: "Emailed or sent an audit", stages: ["contacted", "audit_shared"] },
  { key: "proposal", label: "Proposal stage", hint: "Proposal sent or opened", stages: ["proposal_sent", "proposal_viewed"] },
  { key: "closing", label: "Closing", hint: "Meeting booked or invoiced", stages: ["meeting_scheduled", "invoice_sent"] },
  { key: "won", label: "Won", hint: "Paid, running or delivered", stages: ["paid", "project_started", "project_completed"] },
  { key: "lost", label: "Not going ahead", hint: "Closed out", stages: ["lost"] },
] as const satisfies ReadonlyArray<{ key: string; label: string; hint: string; stages: readonly PipelineStage[] }>;

export type PipelineLevel = typeof PIPELINE_LEVELS[number]["key"];

export function levelOf(stage: PipelineStage): PipelineLevel {
  return (PIPELINE_LEVELS.find((level) => (level.stages as readonly string[]).includes(stage))?.key || "cold") as PipelineLevel;
}

/** What the client panel shows beyond the pipeline row. */
export type PipelineContactDetail = {
  /** Where they operate, for the working-hours check. Null when unknown. */
  clock: import("@/lib/business-hours").CompanyClock | null;
  emails: Array<{ email: string; label: string }>;
  phones: Array<{ phone: string; label: string }>;
  socials: Array<{ platform: string; url: string }>;
  people: Array<{ name: string; title: string | null; email: string | null; phone: string | null; linkedin: string | null }>;
  /** Details the team added by hand, which only they can remove. */
  addedContacts: Array<{ id: string; kind: "email" | "phone" | "social" | "note"; value: string; label: string | null; added_by: string | null }>;
  location: string | null;
  industry: string | null;
  notes: string | null;
  proposals: Array<{
    id: string; title: string; stage: string; sent_at: string | null; first_viewed_at: string | null;
    view_count: number; send_count: number; value: number | null; currency: string | null; created_at: string;
  }>;
  conversations: Array<{
    id: string;
    kind: "outreach" | "proposal" | "logged";
    channel: string;
    direction: "inbound" | "outbound";
    title: string;
    body: string;
    people: string[];
    actor: string | null;
    at: string;
  }>;
};

/** The ways a conversation can be logged by hand. */
export const CONVERSATION_CHANNELS = [
  { key: "call", label: "Call" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "email", label: "Email reply" },
  { key: "meeting", label: "Meeting" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "note", label: "Note" },
] as const;
