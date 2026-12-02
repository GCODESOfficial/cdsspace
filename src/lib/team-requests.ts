/**
 * What a team member can ask the company for.
 *
 * Shared by the member's form, the server that validates it and the admin
 * queue, so the three cannot drift into disagreeing about what a request is.
 * No server imports: the form needs these in the browser.
 */

/**
 * One field on a request form. Declared as a type so a kind can leave out a
 * hint or options without every reader of the list having to narrow a union
 * of eighteen different field shapes.
 */
export type RequestField = {
  key: string;
  label: string;
  type: string;
  required?: boolean;
  hint?: string;
  options?: readonly string[];
};

export const REQUEST_KINDS = [
  {
    key: "overnight_stay",
    label: "Stay in the office overnight",
    blurb: "Working late and staying over, so the office knows who is in the building.",
    subjectLabel: "Which night, and why",
    subjectPlaceholder: "Staying over Thursday to finish the Rivers deck",
    fields: [
      { key: "from_date", label: "First night", type: "date", required: true },
      { key: "to_date", label: "Last night", type: "date", required: false, hint: "Leave empty for a single night." },
      { key: "arrive_at", label: "Arriving by", type: "time", required: false },
      { key: "leave_at", label: "Leaving by", type: "time", required: false },
    ],
    detailsLabel: "What you will be working on",
    detailsPlaceholder: "The work that needs the extra hours, and anything the office should know.",
  },
  {
    key: "book",
    label: "Request a book",
    blurb: "A book, course or subscription the company buys for you.",
    subjectLabel: "Title",
    subjectPlaceholder: "Refactoring UI",
    fields: [
      { key: "author", label: "Author or publisher", type: "text", required: false },
      { key: "link", label: "Link", type: "url", required: false, hint: "Where it can be bought." },
      { key: "format", label: "Format", type: "select", required: false, options: ["Print", "Digital", "Either"] },
      { key: "cost", label: "Roughly what it costs", type: "text", required: false, hint: "In naira, if you know it." },
    ],
    detailsLabel: "How it helps your work",
    detailsPlaceholder: "What you are trying to get better at, and why this is the thing that helps.",
  },
  {
    key: "role_review",
    label: "Review my role and compensation",
    blurb: "Ask for your role, title or pay to be looked at again.",
    subjectLabel: "What you are asking to be reviewed",
    subjectPlaceholder: "Role and compensation review after leading the Zenith rollout",
    fields: [
      { key: "current_role", label: "Your role now", type: "text", required: false },
      { key: "proposed_role", label: "The role you are asking for", type: "text", required: false, hint: "Leave empty if it is the pay, not the title." },
      { key: "since", label: "In this role since", type: "date", required: false },
      { key: "proposed_amount", label: "What you are asking for", type: "text", required: false, hint: "Monthly, in naira. Leave it out if you would rather discuss it." },
    ],
    detailsLabel: "Your case",
    detailsPlaceholder: "What has changed about the work you do, what you have delivered, and what you are taking on now.",
  },
  {
    key: "equipment",
    label: "Request equipment",
    blurb: "A machine, a part, a tool, or something the office needs.",
    subjectLabel: "What you need",
    subjectPlaceholder: "A second monitor for the design desk",
    fields: [
      { key: "item", label: "Item", type: "text", required: false },
      { key: "link", label: "Link", type: "url", required: false },
      { key: "cost", label: "Roughly what it costs", type: "text", required: false },
      { key: "urgency", label: "How soon", type: "select", required: false, options: ["This week", "This month", "No rush"] },
    ],
    detailsLabel: "Why it is needed",
    detailsPlaceholder: "What it is holding up, and whether anything is standing in for it now.",
  },
  {
    key: "time_off",
    label: "Request time off",
    blurb: "Leave, a day off, or time away for something personal.",
    subjectLabel: "What you are asking for",
    subjectPlaceholder: "Two days off for a family event",
    fields: [
      { key: "from_date", label: "First day", type: "date", required: true },
      { key: "to_date", label: "Last day", type: "date", required: false },
      { key: "cover", label: "Who is covering", type: "text", required: false },
    ],
    detailsLabel: "Anything we should know",
    detailsPlaceholder: "What is in flight, and how it is being handled while you are away.",
  },
  {
    key: "other",
    label: "Something else",
    blurb: "Anything that does not fit the list above.",
    subjectLabel: "What you are asking for",
    subjectPlaceholder: "A short line describing it",
    fields: [],
    detailsLabel: "The request",
    detailsPlaceholder: "What you are asking for, and why.",
  },
] as const;

export type RequestKind = typeof REQUEST_KINDS[number]["key"];
export type RequestKindSpec = typeof REQUEST_KINDS[number];

export function requestKind(key: string): RequestKindSpec | null {
  return REQUEST_KINDS.find((entry) => entry.key === key) || null;
}

/** The statuses, and how each one reads to a person. */
export const REQUEST_STATUS_LABELS: Record<string, string> = {
  draft: "Not sent yet",
  submitted: "Waiting for a decision",
  in_review: "Being looked at",
  needs_info: "They have asked you something",
  approved: "Approved",
  declined: "Declined",
  withdrawn: "Withdrawn",
};

/** Statuses an admin still has to do something about. */
export const OPEN_REQUEST_STATUSES = ["submitted", "in_review", "needs_info"] as const;

export function isOpenRequest(status: string) {
  return (OPEN_REQUEST_STATUSES as readonly string[]).includes(status);
}

/**
 * A request's own fields, cleaned to what its kind declares.
 *
 * Anything the kind does not name is dropped rather than stored, so a page
 * that posts an extra field cannot quietly grow the record.
 */
export function cleanRequestFields(kind: string, input: unknown): Record<string, string> {
  const spec = requestKind(kind);
  if (!spec) return {};
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const field of spec.fields) {
    const value = String(source[field.key] ?? "").trim().slice(0, 300);
    if (value) out[field.key] = value;
  }
  return out;
}

/** What is still missing before a request can be sent. */
export function missingForSubmit(kind: string, input: { subject: string; details: string; fields: Record<string, string> }) {
  const spec = requestKind(kind);
  if (!spec) return ["That is not a kind of request we take."];
  const missing: string[] = [];
  if (input.subject.trim().length < 3) missing.push(spec.subjectLabel);
  if (input.details.trim().length < 10) missing.push(spec.detailsLabel);
  for (const field of spec.fields) {
    if (field.required && !input.fields[field.key]) missing.push(field.label);
  }
  return missing;
}
