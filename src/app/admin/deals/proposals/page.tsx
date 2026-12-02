/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDown, ArrowUp, CalendarClock, Check, ChevronRight, ChevronsUpDown, Copy, Download, ExternalLink, Eye, FileImage, FileText, Instagram,
  AlertTriangle, Facebook, Gift, Linkedin, ListChecks, Loader2, Mail, MessageCircle, Paperclip, PenLine, Plus, RotateCw, Search, Send, SquarePen, Trash2, Upload, Users, X, Youtube,
} from "lucide-react";
import ProposalDeckView, { ProposalEditProvider, ProposalKindProvider } from "@/components/proposal/ProposalDeck";
import { FindEmailButton } from "@/components/email/FindEmailButton";
import { CompanyDetailsModal } from "@/components/deals/CompanyDetailsModal";
import { useSelectedLanguage } from "@/lib/use-selected-language";
import { appConfirm } from "@/lib/app-notify";
import { BusinessHoursBadge, outsideHours } from "@/components/deals/BusinessHoursBadge";
import { ProposalVisitsPanel } from "@/components/deals/ProposalVisitsPanel";
import { clockStatus, waitLabel, type CompanyClock } from "@/lib/business-hours";
import {
  insertDeckItem, normalizeDeck, proposalKind, PROPOSAL_STAGES, removeDeckItem, setDeckValue,
  type ProposalDeck, type ProposalKind, type ProposalStage,
} from "@/lib/proposal-deck";
import { PageNotice } from "@/components/ui/PageNotice";
import { useBulkSelection, BulkActionBar, BulkRowCheckbox } from "@/components/ui/BulkSelection";
import { whatsAppChannel, type OutreachChannel } from "@/lib/proposal-outreach";

type SendStyle = "recommended" | "unconventional";
const SEND_STYLES: Array<{ key: SendStyle; label: string; hint: string }> = [
  { key: "recommended", label: "Recommended first email", hint: "Written from this proposal. Plain, direct, and clear on what they gain." },
  { key: "unconventional", label: "Unconventional opener", hint: "Written from this proposal. Short and unexpected, to make a busy reader stop." },
];

type Proposal = {
  id: string; public_token: string; brand_name: string; title: string; focus_area: string;
  recipient_email: string | null; status: string; stage: ProposalStage | "archived";
  /** The subject last sent, or the one written when the proposal was raised. */
  email_subject?: string | null;
  deck: ProposalDeck; content: any; sources: Array<{ title?: string; url: string; kind?: string }>;
  /** Standard deck or Christmas offer. Decides the artwork and the starting copy. */
  kind?: ProposalKind | null;
  cover_preview_url?: string | null; deal_value: string | null; expected_close_on: string | null;
  client_note: string | null; view_count: number; send_count: number; last_viewed_at: string | null;
  last_sent_at: string | null; created_at: string; updated_at: string;
  /** Exactly what the last send used, so a resend can repeat it. */
  last_send?: { to?: string[]; cc?: string[]; bcc?: string[]; subject?: string; message?: string } | null;
  /**
   * Whether the company behind this was ever researched.
   *
   * "manual" means somebody wrote the brief themselves, which is its own
   * kind of research. "unresearched" means a register row reached a proposal
   * with nothing behind it.
   */
  research_state?: "researched" | "unresearched" | "manual" | null;
};
/** A proposal waiting to be emailed at a chosen moment. */
type ScheduledSend = { id: string; proposal_id: string; send_at: string; reason: string | null; status: string; recipients: string[] };
type ProposalEvent = { id: string; proposal_id: string; event_type: string; actor: string | null; detail: string | null; created_at: string };
type Editor = {
  title: string; recipient_email: string; focus_area: string; deal_value: string;
  expected_close_on: string; client_note: string; deck: ProposalDeck;
};

type ChecklistProspect = {
  id: string; display_name: string; company_name: string | null; category: string; status: string;
  website: string | null; social_url: string | null; email: string | null; phone: string | null;
  location: string | null; notes: string | null; next_action: string | null; research_brief: string | null;
  follow_up_at: string | null;
};

type ProposalFieldRewriteContextValue = {
  activePath: string;
  rewrite: (path: string, currentValue: string) => void;
};
const ProposalFieldRewriteContext = createContext<ProposalFieldRewriteContextValue>({ activePath: "", rewrite: () => {} });

const EMPTY_FORM = { brand_name: "", target_url: "", social_url: "", recipient_email: "", focus_area: "", title: "", prospect_id: "", kind: "standard" as ProposalKind };
const PROSPECT_STATUS_LABEL: Record<string, string> = {
  to_research: "To research", ready: "Ready", contacted: "Contacted",
  follow_up: "Follow up", converted: "Converted",
};
const OPEN_STAGES: Array<ProposalStage> = ["draft", "ready", "sent", "viewed", "negotiation", "won", "lost"];
const STAGE_TONE: Record<string, string> = {
  draft: "bg-slate-100 text-slate-600", ready: "bg-blue-50 text-[#0A4FE8]", sent: "bg-indigo-50 text-indigo-700",
  viewed: "bg-amber-50 text-amber-700", negotiation: "bg-violet-50 text-violet-700",
  won: "bg-emerald-50 text-emerald-700", lost: "bg-rose-50 text-rose-700", archived: "bg-slate-100 text-slate-500",
};

function money(value: string | null) {
  const amount = Number(value || 0);
  return amount ? amount.toLocaleString("en-US", { maximumFractionDigits: 0 }) : "";
}
function when(value: string | null) {
  return value ? new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
}

/** Columns the proposal table can be ordered by. */
type SortColumn = "brand" | "title" | "stage" | "recipient" | "value" | "engagement" | "activity";

/** Stable across renders, so the selection hook does not resubscribe each time. */
const proposalId = (item: Proposal) => item.id;

export default function DealProposalsPage() {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [prospects, setProspects] = useState<ChecklistProspect[]>([]);
  const [events, setEvents] = useState<ProposalEvent[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [stageFilter, setStageFilter] = useState<"all" | ProposalStage>("all");
  const [search, setSearch] = useState("");
  // Newest activity first is what a list of live proposals is usually read for.
  const [sort, setSort] = useState<{ column: SortColumn; direction: "asc" | "desc" }>({ column: "activity", direction: "desc" });
  const [tab, setTab] = useState<"edit" | "preview" | "activity">("edit");
  // A proposal is shown and downloaded in the language the reader chose. The
  // stored proposal stays in English, so editing always edits the source.
  const lang = useSelectedLanguage();
  const [translatedDeck, setTranslatedDeck] = useState<ProposalDeck | null>(null);
  const [translating, setTranslating] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  // The two ways into a proposal: paste the line the research produced, or
  // fill the fields by hand. Reading a brief fills the same fields, so the
  // person always sees and approves what will be generated.
  const [createMode, setCreateMode] = useState<"brief" | "fields">("brief");
  const [brief, setBrief] = useState("");
  const [briefRead, setBriefRead] = useState<{ detected: Record<string, string>; missing: string[] } | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [sendMessage, setSendMessage] = useState("");
  const [sendSubject, setSendSubject] = useState("");
  // The two kinds of email a proposal can go out with. Each keeps its own draft,
  // edits included, so switching to compare them loses nothing.
  const [sendStyle, setSendStyle] = useState<SendStyle>("unconventional");
  const [firstEmailSource, setFirstEmailSource] = useState<"research" | "written" | null>(null);
  const sendDrafts = useRef<Partial<Record<SendStyle, { message: string; subject: string }>>>({});
  const draftRequest = useRef(0);
  // Optional for the proposal email: who it greets, and a picture above it.
  const [sendRecipientName, setSendRecipientName] = useState("");
  const [emailCover, setEmailCover] = useState<{ path: string; previewUrl: string } | null>(null);
  // The company profile: one PDF, uploaded once, attached when ticked.
  const [companyProfile, setCompanyProfile] = useState<{ file_name: string; size_bytes: number; uploaded_at: string; uploaded_by: string | null } | null>(null);
  const [profileBusy, setProfileBusy] = useState<"" | "upload" | "remove">("");
  const [attachProfile, setAttachProfile] = useState(false);
  /**
   * The proposal itself as a file. On by default: the recipient should get to
   * choose how to read it, and an attachment is what survives a reader who
   * will not click a link in a message from somebody they do not know.
   */
  const [attachProposal, setAttachProposal] = useState(true);
  // The send window: To (every address on file, editable), CC and BCC.
  const [sendOpen, setSendOpen] = useState(false);
  // Email is one way in. The other is their WhatsApp or a social inbox, which
  // for a lot of these companies is read faster.
  const [sendTab, setSendTab] = useState<"email" | "direct">("email");
  const [outreachChannels, setOutreachChannels] = useState<OutreachChannel[]>([]);
  const [outreachMessage, setOutreachMessage] = useState("");
  const [outreachLink, setOutreachLink] = useState("");
  const [outreachLoaded, setOutreachLoaded] = useState(false);
  const [outreachCountry, setOutreachCountry] = useState("");
  // Research rarely holds a number, and their WhatsApp is often on the very
  // page the sender is looking at, so one can be typed straight in.
  const [waNumber, setWaNumber] = useState("");
  const [copiedKey, setCopiedKey] = useState("");
  const [sendTo, setSendTo] = useState<string[]>([]);
  const [sendCc, setSendCc] = useState<string[]>([]);
  const [sendBcc, setSendBcc] = useState<string[]>([]);
  const [knownRecipients, setKnownRecipients] = useState<Array<{ email: string; label: string }>>([]);
  // Where the company is, so the window can show whether it is their working day.
  const [recipientClock, setRecipientClock] = useState<CompanyClock | null>(null);
  /**
   * The company's website and social accounts, for the address search.
   *
   * Carried back with the recipients rather than fetched separately: the
   * search needs the domain to look at and the profiles to read, and both
   * are already being looked up to work out whether it is their working day.
   */
  const [searchTargets, setSearchTargets] = useState<{ website: string; socials: string[] }>({ website: "", socials: [] });
  /** Proposals already waiting to go out at a chosen moment. */
  const [scheduled, setScheduled] = useState<ScheduledSend[]>([]);
  const [clockLoaded, setClockLoaded] = useState(false);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const profileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void fetch("/api/admin/deals/company-profile", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload) => { if (payload?.ok) setCompanyProfile(payload.profile || null); })
      .catch(() => undefined);
  }, []);
  const uploadCompanyProfile = async (file: File) => {
    if (!/\.pdf$/i.test(file.name)) { setNotice({ tone: "error", text: "The company profile must be a PDF." }); return; }
    setProfileBusy("upload"); setNotice(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch("/api/admin/deals/company-profile", { method: "POST", body: form });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || (response.status === 413 ? "That PDF is too large." : "The company profile could not be uploaded."));
      setCompanyProfile(payload.profile || null);
      setNotice({ tone: "success", text: `Company profile ${companyProfile ? "replaced" : "uploaded"}. Tick it when sending a proposal to attach it.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The company profile could not be uploaded." });
    } finally { setProfileBusy(""); }
  };
  const removeCompanyProfile = async () => {
    if (!(await appConfirm({ title: "Remove the company profile?", message: "Proposals can no longer attach it until a new one is uploaded.", confirmLabel: "Remove" }))) return;
    setProfileBusy("remove");
    try {
      const response = await fetch("/api/admin/deals/company-profile", { method: "DELETE" });
      if (!response.ok) throw new Error("The company profile could not be removed.");
      setCompanyProfile(null);
      setAttachProfile(false);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The company profile could not be removed." });
    } finally { setProfileBusy(""); }
  };
  const [uploadingEmailCover, setUploadingEmailCover] = useState(false);
  const emailCoverInput = useRef<HTMLInputElement | null>(null);
  const [note, setNote] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  // The proposal opens over the table rather than beside it, so the list stays
  // the whole page and one proposal is one focused surface.
  const [detailOpen, setDetailOpen] = useState(false);
  /** The replacement brief, and whether the box for it is open. */
  const [regenerateOpen, setRegenerateOpen] = useState(false);
  const [regenerateBrief, setRegenerateBrief] = useState("");
  /**
   * The proposal whose company is being inspected.
   *
   * Separate from the proposal editor on purpose: the question "is this the
   * right company" comes before "is this the right wording", and answering
   * it should not mean opening the thing you are not yet sure you should
   * send.
   */
  const [companyFor, setCompanyFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  const [rewritingField, setRewritingField] = useState("");
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const lastSaved = useRef("");
  const chatContextApplied = useRef(false);

  const selected = useMemo(() => proposals.find((item) => item.id === selectedId) || null, [proposals, selectedId]);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rows = proposals.filter((item) => {
      if (stageFilter === "all" ? item.stage === "archived" : item.stage !== stageFilter) return false;
      if (!term) return true;
      // Searched across what is actually on screen, so a result always explains
      // itself: the brand, the proposal, who it went to and the stage.
      return [item.brand_name, item.title, item.recipient_email, item.stage]
        .some((field) => String(field || "").toLowerCase().includes(term));
    });

    const direction = sort.direction === "asc" ? 1 : -1;
    const text = (value: unknown) => String(value || "").trim().toLowerCase();
    const activityOf = (item: Proposal) => item.last_viewed_at || item.last_sent_at || item.updated_at || "";

    return [...rows].sort((a, b) => {
      switch (sort.column) {
        case "brand": return direction * text(a.brand_name).localeCompare(text(b.brand_name));
        case "title": return direction * text(a.title).localeCompare(text(b.title));
        case "stage": return direction * text(a.stage).localeCompare(text(b.stage));
        // An unset recipient sorts to the end either way, because it is an
        // absence rather than a name that happens to begin with a space.
        case "recipient": {
          const left = text(a.recipient_email);
          const right = text(b.recipient_email);
          if (!left !== !right) return left ? -1 : 1;
          return direction * left.localeCompare(right);
        }
        case "value": return direction * (Number(a.deal_value || 0) - Number(b.deal_value || 0));
        case "engagement": return direction * ((Number(a.send_count || 0) + Number(a.view_count || 0)) - (Number(b.send_count || 0) + Number(b.view_count || 0)));
        default: return direction * activityOf(a).localeCompare(activityOf(b));
      }
    });
  }, [proposals, stageFilter, search, sort]);

  const toggleSort = (column: SortColumn) => {
    setSort((current) => current.column === column
      ? { column, direction: current.direction === "asc" ? "desc" : "asc" }
      // A fresh column starts descending for the numeric and date ones, where
      // the biggest or newest is what anyone looks for first.
      : { column, direction: ["value", "engagement", "activity"].includes(column) ? "desc" : "asc" });
  };
  const funnel = useMemo(() => {
    const counts: Record<string, { total: number; value: number }> = {};
    OPEN_STAGES.forEach((stage) => { counts[stage] = { total: 0, value: 0 }; });
    proposals.forEach((item) => {
      const bucket = counts[item.stage];
      if (bucket) { bucket.total += 1; bucket.value += Number(item.deal_value || 0); }
    });
    return counts;
  }, [proposals]);
  const selectedEvents = useMemo(
    () => events.filter((event) => event.proposal_id === selectedId),
    [events, selectedId],
  );

  /**
   * Which rows are ticked.
   *
   * Over the visible rows rather than every proposal, so a tick cannot
   * survive a change of stage or a search and take an unseen proposal with it.
   */
  const selection = useBulkSelection(visible, proposalId);

  const load = async () => {
    const response = await fetch("/api/admin/deals?resource=proposals", { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "Could not load proposals.");
    setProposals(json.proposals || []);
    setProspects(json.prospects || []);
    setEvents(json.events || []);
    setScheduled(json.scheduled || []);
    // ?proposal=<id> lets other surfaces (a kickoff booking on the consultation
    // list, for one) link straight to the proposal they are talking about.
    const requested = new URLSearchParams(window.location.search).get("proposal") || "";
     
    const requestedExists = (json.proposals || []).some((item: any) => item.id === requested);
    if (requestedExists) { setSelectedId(requested); setDetailOpen(true); }
  };

  const pickedProspect = useMemo(
    () => prospects.find((item) => item.id === form.prospect_id) || null,
    [prospects, form.prospect_id],
  );

  /**
   * Pulling a prospect in fills what the checklist already knows so nobody
   * retypes a company they have already researched. Every field stays editable:
   * this is a starting point, not a lock.
   */
  const applyProspect = (id: string) => {
    const prospect = prospects.find((item) => item.id === id);
    // Picking a prospect fills the company's details. It must not undo the
    // kind the person already chose, which is asked before any of this.
    if (!prospect) { setForm((current) => ({ ...EMPTY_FORM, kind: current.kind })); return; }
    const focus = [prospect.next_action, prospect.notes].map((value) => (value || "").trim()).filter(Boolean).join("\n\n")
      || (prospect.research_brief || "").trim().slice(0, 900);
    setForm((current) => ({
      ...current,
      prospect_id: prospect.id,
      brand_name: prospect.company_name || prospect.display_name,
      target_url: prospect.website || "",
      social_url: prospect.social_url || "",
      recipient_email: prospect.email || "",
      title: "",
      focus_area: focus,
    }));
  };
  useEffect(() => {
    load().catch((error) => setNotice({ tone: "error", text: error.message })).finally(() => setLoading(false));
  }, []);  

  useEffect(() => {
    if (chatContextApplied.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("action") !== "create") return;
    chatContextApplied.current = true;
    const brandName = (params.get("brand") || "").trim();
    const recipientEmail = (params.get("email") || "").trim();
    setForm((current) => ({
      ...current,
      brand_name: brandName || current.brand_name,
      recipient_email: recipientEmail || current.recipient_email,
    }));
    setShowCreate(true);
    setNotice({ tone: "success", text: `${brandName || "The client"} is selected. Add the opportunity and source link to generate their proposal.` });
  }, []);

  // The translation is a rendering of the saved proposal, fetched when the
  // language or the proposal changes and discarded on the way back to English.
  useEffect(() => {
    if (!selected || lang === "en") { setTranslatedDeck(null); setTranslating(false); return; }
    let cancelled = false;
    setTranslating(true);
    fetch(`/api/admin/deals/proposals/${selected.id}/deck?lang=${encodeURIComponent(lang)}`, { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || "The proposal could not be translated.");
        if (!cancelled) setTranslatedDeck(json.deck || null);
      })
      .catch(() => { if (!cancelled) setTranslatedDeck(null); })
      .finally(() => { if (!cancelled) setTranslating(false); });
    return () => { cancelled = true; };
  }, [lang, selected]);

  useEffect(() => {
    if (!selected) { setEditor(null); return; }
    const next: Editor = {
      title: selected.title || "",
      recipient_email: selected.recipient_email || "",
      focus_area: selected.focus_area || "",
      deal_value: selected.deal_value ? String(Number(selected.deal_value)) : "",
      expected_close_on: selected.expected_close_on ? String(selected.expected_close_on).slice(0, 10) : "",
      client_note: selected.client_note || "",
      deck: normalizeDeck(selected.deck, { brandName: selected.brand_name, focusArea: selected.focus_area, title: selected.title, kind: proposalKind(selected.kind) }),
    };
    setEditor(next);
    lastSaved.current = JSON.stringify(next);
    setSaveState("saved");
    setSendMessage("");
    setSendStyle("unconventional");
    setFirstEmailSource(null);
    sendDrafts.current = {};
    draftRequest.current += 1;
    setSendRecipientName("");
    setEmailCover(null);
    setNote("");
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selected || !editor) return;
    const signature = JSON.stringify(editor);
    if (signature === lastSaved.current) return;
    setSaveState("saving");
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/admin/deals", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "save_proposal", id: selected.id, ...editor, content: selected.content }),
        });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || "Autosave failed.");
        lastSaved.current = signature;
        setSaveState("saved");
        setProposals((items) => items.map((item) => (item.id === selected.id ? { ...item, ...json.proposal, cover_preview_url: item.cover_preview_url } : item)));
      } catch {
        setSaveState("error");
      }
    }, 900);
    return () => window.clearTimeout(timer);
  }, [editor, selected]);

  const openProposal = (id: string) => { setSelectedId(id); setTab("edit"); setDetailOpen(true); };
  // Autosave runs on a debounce, so the popup stays open until the last edit
  // has landed rather than closing on top of an in-flight save.
  const closeProposal = () => { if (saveState !== "saving") setDetailOpen(false); };

  useEffect(() => {
    if (!detailOpen) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") closeProposal(); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [detailOpen, saveState]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * A slide edited in place. Same state and same autosave as the form fields
   * above, so the two views are never out of step with each other.
   */
  const editSlide = (path: string, value: string) => {
    setEditor((current) => (current ? { ...current, deck: setDeckValue(current.deck, path, value) } : current));
  };
  // Adding or removing a bullet straight on the slide.
  const insertSlideItem = (path: string, index: number, item: unknown) => {
    setEditor((current) => (current ? { ...current, deck: insertDeckItem(current.deck, path, index, item) } : current));
  };
  const removeSlideItem = (path: string, index: number) => {
    setEditor((current) => (current ? { ...current, deck: removeDeckItem(current.deck, path, index) } : current));
  };

  const patchDeck = (patch: Partial<ProposalDeck>) => {
    setEditor((current) => (current ? { ...current, deck: { ...current.deck, ...patch } } : current));
  };

  const applyRewrittenField = (path: string, value: string) => {
    setEditor((current) => {
      if (!current) return current;
      if (path === "proposal.title") return { ...current, title: value };
      if (path === "proposal.focus_area") return { ...current, focus_area: value };
      if (path === "who_we_are.body") {
        return { ...current, deck: { ...current.deck, who_we_are: { ...current.deck.who_we_are, body: value.split("\n").map((item) => item.trim()).filter(Boolean).slice(0, 4) } } };
      }
      if (path === "rewind.problems") {
        return { ...current, deck: { ...current.deck, rewind: { ...current.deck.rewind, problems: value.split("\n").map((item) => item.trim()).filter(Boolean).slice(0, 6) } } };
      }
      if (path === "payoff.items") {
        return { ...current, deck: { ...current.deck, payoff: { ...current.deck.payoff, items: value.split("\n").map((item) => item.trim()).filter(Boolean).slice(0, 10) } } };
      }
      return { ...current, deck: setDeckValue(current.deck, path, value) };
    });
  };

  const rewriteField = async (path: string, currentValue: string) => {
    if (!selected || !editor || rewritingField) return;
    setRewritingField(path);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/deals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rewrite_proposal_field",
          id: selected.id,
          field_path: path,
          current_value: currentValue,
          title: editor.title,
          focus_area: editor.focus_area,
          deck: editor.deck,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "This field could not be rewritten.");
      const value = String(json.value || "").trim();
      if (!value) throw new Error("The rewrite was empty. Please try again.");
      applyRewrittenField(path, value);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "This field could not be rewritten." });
    } finally {
      setRewritingField("");
    }
  };

  /**
   * Reads the pasted brief into the form.
   *
   * Nothing is created here. The fields fill, the view switches to them, and
   * the person checks the reading before generating: a sector read slightly
   * wrong is a two second edit at this point and a wrong proposal after it.
   */
  const readBrief = async () => {
    const text = brief.trim();
    if (!text) { setNotice({ tone: "error", text: "Paste the brief first." }); return; }
    setBusy("brief"); setNotice(null);
    try {
      const response = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "read_brief", text }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The brief could not be read.");
      setForm((current) => ({ ...current, ...json.fields, prospect_id: "" }));
      setBriefRead({ detected: json.detected || {}, missing: Array.isArray(json.missing) ? json.missing : [] });
      setCreateMode("fields");
      setNotice({
        tone: json.missing?.length ? "error" : "success",
        text: json.missing?.length
          ? `Read the brief. Still needed: ${json.missing.join(", ")}.`
          : "Read the brief. Check the fields, then generate.",
      });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The brief could not be read." });
    } finally { setBusy(""); }
  };

  const generate = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("generate"); setNotice(null);
    try {
      let coverData: { storage_path?: string; preview_url?: string } = {};
      if (cover) {
        const data = new FormData(); data.append("file", cover);
        const upload = await fetch("/api/admin/deals/upload", { method: "POST", body: data });
        coverData = await upload.json().catch(() => ({}));
        if (!upload.ok) throw new Error((coverData as any).error || "Cover upload failed.");
      }
      const response = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_proposal", ...form, cover_storage_path: coverData.storage_path || "" }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Proposal generation failed.");
      const proposal = { ...json.proposal, cover_preview_url: coverData.preview_url || null } as Proposal;
      setProposals((items) => [proposal, ...items]);
      setSelectedId(proposal.id); setDetailOpen(true); setForm(EMPTY_FORM); setCover(null); setShowCreate(false); setBrief(""); setBriefRead(null); setCreateMode("brief"); setTab("edit");
      setNotice({ tone: "success", text: "Proposal generated. Review every slide before sending." });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Proposal generation failed." });
    } finally { setBusy(""); }
  };

  /**
   * Writes this proposal again, from a brief that replaces the one it was
   * written from.
   *
   * Editing a slide fixes a sentence. When the brief itself was wrong, or
   * the engagement has changed, every slide is wrong together and correcting
   * them one at a time is slower than starting over. This keeps the row and
   * its public token, so a link already sent still opens and the view
   * history stays with the company.
   */
  const regenerate = async () => {
    if (!selected) return;
    const text = regenerateBrief.trim();
    if (text.length < 12) {
      setNotice({ tone: "error", text: "Paste the new brief first. One line with the company, their link and what we would do for them is enough." });
      return;
    }
    const confirmed = await appConfirm({
      title: "Write this proposal again?",
      message: `Every slide for ${selected.brand_name} is replaced by one written from the new brief. The link already shared keeps working, and anything typed into the current slides is lost.`,
      confirmLabel: "Rewrite it",
    });
    if (!confirmed) return;

    setBusy("regenerate"); setNotice(null);
    try {
      const read = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "read_brief", text }),
      });
      const readJson = await read.json().catch(() => ({}));
      if (!read.ok) throw new Error(readJson.error || "The brief could not be read.");

      const response = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "regenerate_proposal",
          id: selected.id,
          ...readJson.fields,
          kind: selected.kind || "standard",
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "It could not be written again.");
      setProposals((items) => items.map((item) => (item.id === json.proposal.id ? { ...item, ...json.proposal } : item)));
      setRegenerateBrief("");
      setRegenerateOpen(false);
      setNotice({ tone: "success", text: "Written again from the new brief. Read every slide before sending." });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "It could not be written again." });
    } finally { setBusy(""); }
  };

  const post = async (payload: Record<string, unknown>, label: string) => {
    setBusy(label); setNotice(null);
    try {
      const response = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Request failed.");
      return json;
    } finally { setBusy(""); }
  };

  /**
   * Their number and their accounts, each as a link that opens the
   * conversation. Opened once per send window; "write" asks for fresh copy.
   */
  const loadOutreach = async (write: boolean) => {
    if (!selected) return;
    setBusy(write ? "write-dm" : "outreach"); setNotice(null);
    try {
      const response = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "proposal_outreach", id: selected.id, write, message: write ? "" : outreachMessage }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The outreach links could not be prepared.");
      setOutreachChannels(Array.isArray(json.channels) ? json.channels : []);
      setOutreachMessage(String(json.message || ""));
      setOutreachLink(String(json.link || ""));
      setOutreachCountry(String(json.countryIso || ""));
      setOutreachLoaded(true);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The outreach links could not be prepared." });
    } finally { setBusy(""); }
  };

  /** The message as it stands, with the proposal link on its own line. */
  const outreachText = useMemo(() => {
    const body = outreachMessage.trim().replace(/\s*https?:\/\/\S+\s*$/i, "").trim();
    return outreachLink ? `${body}\n\n${outreachLink}` : body;
  }, [outreachMessage, outreachLink]);

  /** The number typed in the window, once it is a number that can be dialled. */
  const typedWhatsApp = useMemo(
    () => (waNumber.trim() ? whatsAppChannel({ phone: waNumber, countryIso: outreachCountry, source: "Typed here", message: outreachText }) : null),
    [waNumber, outreachCountry, outreachText],
  );

  const copyOutreach = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? "" : current)), 2000);
    } catch {
      setNotice({ tone: "error", text: "The message could not be copied. Select it and copy manually." });
    }
  };

  /**
   * Opens their inbox and records it. A proposal that went out on WhatsApp is
   * still a proposal that went out, and the timeline is where that is read.
   */
  const openChannel = (channel: OutreachChannel) => {
    const target = channel.messageUrl || channel.profileUrl;
    window.open(target, "_blank", "noopener,noreferrer");
    void copyOutreach(channel.key, outreachText);
    if (!selected) return;
    void fetch("/api/admin/deals", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add_proposal_note", id: selected.id, note: `Opened ${channel.label} (${channel.handle}) to send the proposal. The message is on the clipboard.` }),
    }).then(() => load()).catch(() => { /* the message still went */ });
  };

  /** Opens the send window with every address on file for this company in To. */
  const openSend = async () => {
    if (!selected || !editor) return;
    setSendOpen(true);
    setSendTab("email");
    setOutreachChannels([]); setOutreachMessage(""); setOutreachLink(""); setOutreachLoaded(false); setCopiedKey(""); setWaNumber(""); setOutreachCountry("");
    setSendCc([]); setSendBcc([]);
    setRecipientClock(null); setClockLoaded(false);
    const fallback = String(editor.recipient_email || "").split(/[\s,;]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
    setSendTo(fallback);
    // The opening line and the subject are always drafted for the sender; both
    // stay editable. A subject already saved on the proposal is kept.
    if (!sendMessage.trim()) {
      setSendSubject(String(selected.email_subject || "").trim());
      void draftSendMessage();
    }
    setLoadingRecipients(true);
    try {
      const response = await fetch("/api/admin/deals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "proposal_recipients", id: selected.id }) });
      const json = await response.json().catch(() => ({}));
      const found: Array<{ email: string; label: string }> = Array.isArray(json.recipients) ? json.recipients : [];
      setKnownRecipients(found);
      setRecipientClock(json.clock || null);
      setSearchTargets({
        website: String(json.website || ""),
        socials: Array.isArray(json.socials) ? json.socials.map((entry: unknown) => String(entry || "")).filter(Boolean) : [],
      });
      setClockLoaded(true);
      if (found.length) setSendTo(Array.from(new Set([...fallback, ...found.map((entry) => entry.email)])));
    } catch { /* the window still works with what was typed */ } finally { setLoadingRecipients(false); }
  };

  /**
   * Sends the last proposal email again: the same people, subject, opening
   * line and attachments.
   *
   * It takes the proposal to resend rather than reading whichever one is open,
   * so the same confirmation and the same request serve both the row button in
   * the list and the button inside the editor. Nothing is retyped and nothing
   * is regenerated: the send is replayed from what was recorded when it went
   * out, which is what "same email as before" has to mean.
   */
  const resendProposal = async (target?: Proposal) => {
    const proposal = target || selected;
    if (!proposal) return;
    const last = proposal.last_send;
    const to = last?.to?.length ? last.to : String(proposal.recipient_email || "").split(/[\s,;]+/).filter(Boolean);
    const copies = [last?.cc?.length ? `CC ${last.cc.join(", ")}` : "", last?.bcc?.length ? `BCC ${last.bcc.length}` : ""].filter(Boolean).join(" · ");
    let timing = "";
    try {
      const response = await fetch("/api/admin/deals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "proposal_recipients", id: proposal.id }) });
      const json = await response.json().catch(() => ({}));
      const clock = json.clock as CompanyClock | null;
      if (clock && outsideHours(clock)) {
        const status = clockStatus(clock);
        timing = ` Note: it is ${status.local.map((entry) => `${entry.weekday} ${entry.time}${status.local.length > 1 ? ` ${entry.label}` : ""}`).join(", ")} in ${clock.place}, outside their working hours${status.nextOpen ? `; they open in ${waitLabel(new Date(), status.nextOpen)}` : ""}.`;
      }
    } catch { /* the resend still works without the clock */ }
    const go = await appConfirm({
      title: `Resend the ${proposal.brand_name} proposal?`,
      // Said in full, because from the list there is no open editor to check
      // against: who it goes to, under what subject, and with what attached.
      message: `It goes again to ${to.join(", ") || "the last recipient"}${copies ? ` (${copies})` : ""}${last?.subject ? `, under the subject "${last.subject}"` : ""}, with the same opening line and attachments.${last ? "" : " This proposal was sent before sends were remembered, so a fresh opening line is written."}${timing}`,
      confirmLabel: "Resend",
    });
    if (!go) return;
    try {
      await post({ action: "resend_proposal", id: proposal.id }, `resend:${proposal.id}`);
      await load();
      setNotice({ tone: "success", text: `Proposal email sent again to ${to.join(", ")}.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The proposal could not be resent." });
    }
  };

  /** Everything the send panel would email, exactly as it stands now. */
  const sendPayload = () => ({
    recipient_emails: sendTo, cc: sendCc, bcc: sendBcc,
    message: sendMessage, subject: sendSubject,
    recipient_name: sendRecipientName, cover_storage_path: emailCover?.path || "",
    attach_profile: Boolean(attachProfile && companyProfile),
    attach_proposal: attachProposal,
  });

  /** The send waiting on the proposal that is open, if there is one. */
  const pendingSend = selected ? scheduled.find((entry) => entry.proposal_id === selected.id) || null : null;

  /** When the recipient company next opens, when that is not now. */
  const openingMoment = recipientClock && outsideHours(recipientClock) ? clockStatus(recipientClock).nextOpen : null;

  /**
   * Holding the proposal until the company opens.
   *
   * The moment comes from the same clock the badge shows, so what is scheduled
   * is exactly the hour the panel said they start work. The message is stored
   * as it stands now, which is what makes the wait safe: editing the proposal
   * afterwards cannot change what was approved to go out.
   */
  const scheduleProposal = async () => {
    if (!selected || !recipientClock) return;
    if (!sendTo.length) { setNotice({ tone: "error", text: "Add at least one recipient." }); return; }
    const status = clockStatus(recipientClock);
    if (!status.nextOpen) return;
    try {
      const json = await post({
        action: "schedule_proposal", id: selected.id,
        send_at: status.nextOpen.toISOString(),
        reason: `The start of their working day in ${recipientClock.place}`,
        ...sendPayload(),
      }, "schedule");
      setScheduled((items) => [...items.filter((entry) => entry.proposal_id !== selected.id), json.scheduled]);
      setSendOpen(false);
      setNotice({
        tone: "success",
        text: `The proposal will be sent to ${sendTo.join(", ")} at ${status.nextOpen.toLocaleString(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" })} your time, when ${recipientClock.place} opens. It goes out whether or not anyone is here.`,
      });
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The proposal could not be scheduled." });
    }
  };

  const cancelScheduled = async (entry: ScheduledSend) => {
    try {
      await post({ action: "cancel_scheduled_proposal", id: entry.id }, "schedule");
      setScheduled((items) => items.filter((item) => item.id !== entry.id));
      setNotice({ tone: "success", text: "The scheduled send was cancelled. Nothing has been emailed." });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The scheduled send could not be cancelled." });
    }
  };

  const sendProposal = async () => {
    if (!selected || !editor) return;
    if (!sendTo.length) { setNotice({ tone: "error", text: "Add at least one recipient." }); return; }
    if (recipientClock && outsideHours(recipientClock)) {
      const status = clockStatus(recipientClock);
      const local = status.local.map((entry) => `${entry.weekday} ${entry.time}${status.local.length > 1 ? ` ${entry.label}` : ""}`).join(", ");
      const go = await appConfirm({
        title: "They are not at work right now",
        message: `It is ${local} in ${recipientClock.place}.${status.nextOpen ? ` Their working day starts in ${waitLabel(new Date(), status.nextOpen)}.` : ""} An email now waits under their overnight mail and may only get an out-of-office reply. Send anyway?`,
        confirmLabel: "Send anyway",
      });
      if (!go) return;
    }
    try {
      const sendResult = await post({
        action: "send_proposal", id: selected.id, recipient_emails: sendTo, cc: sendCc, bcc: sendBcc,
        message: sendMessage, subject: sendSubject,
        recipient_name: sendRecipientName, cover_storage_path: emailCover?.path || "",
        attach_profile: Boolean(attachProfile && companyProfile),
        attach_proposal: attachProposal,
      }, "send");
      setEditor({ ...editor, recipient_email: sendTo[0] });
      setSendOpen(false);
      await load();
      const extra = [sendCc.length ? `CC ${sendCc.length}` : "", sendBcc.length ? `BCC ${sendBcc.length}` : ""].filter(Boolean).join(", ");
      const attachedNames = [attachProposal ? "the proposal PDF" : "", attachProfile && companyProfile ? "the company profile" : ""].filter(Boolean);
      const sentText = `Proposal sent to ${sendTo.join(", ")}${extra ? ` (${extra})` : ""}${attachedNames.length ? `, with ${attachedNames.join(" and ")} attached` : ""}.`;
      // Accepted by the mail server is not the same as landing in an inbox.
      setNotice(sendResult?.deliverability
        ? { tone: "error", text: `${sentText} Delivery warning: ${sendResult.deliverability}` }
        : { tone: "success", text: sentText });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Proposal could not be sent." });
    }
  };

  /** Uploads the email's optional cover at once; only its storage path is kept. */
  const uploadEmailCover = async (file: File) => {
    setUploadingEmailCover(true); setNotice(null);
    try {
      const form = new FormData();
      form.append("kind", "email_cover");
      form.append("file", file);
      const response = await fetch("/api/admin/deals/upload", { method: "POST", body: form });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The image could not be uploaded.");
      setEmailCover({ path: json.storage_path, previewUrl: json.preview_url });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "The image could not be uploaded." });
    } finally { setUploadingEmailCover(false); }
  };

  // Drafts the email opening line from the deck the client is about to read.
  const draftSendMessage = async (style: SendStyle = sendStyle) => {
    if (!selected) return;
    const request = ++draftRequest.current;
    try {
      const json = await post({ action: "draft_proposal_message", id: selected.id, style }, "draft-message");
      // Switched kinds while this was being written: the answer is for a draft
      // no longer on screen, and must not land in the other one's fields.
      if (request !== draftRequest.current) return;
      if (json.message) setSendMessage(String(json.message));
      // The subject is written with the opening so the two carry one idea.
      if (json.subject) setSendSubject(String(json.subject));
      if (style === "recommended") setFirstEmailSource(json.source === "research" ? "research" : "written");
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Opening line could not be drafted." });
    }
  };

  /** Moves between the two kinds of email, keeping what is typed in each. */
  const chooseSendStyle = (next: SendStyle) => {
    if (next === sendStyle) return;
    sendDrafts.current[sendStyle] = { message: sendMessage, subject: sendSubject };
    draftRequest.current += 1;
    setSendStyle(next);
    const kept = sendDrafts.current[next];
    setSendMessage(kept?.message || "");
    setSendSubject(kept?.subject || "");
    if (!kept?.message.trim()) void draftSendMessage(next);
  };

  const setStage = async (stage: string) => {
    if (!selected) return;
    try {
      const json = await post({ action: "set_proposal_stage", id: selected.id, stage }, "stage");
      setProposals((items) => items.map((item) => (item.id === selected.id ? { ...item, ...json.proposal, cover_preview_url: item.cover_preview_url } : item)));
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Stage could not be updated." });
    }
  };

  const addNote = async () => {
    if (!selected || !note.trim()) return;
    try {
      await post({ action: "add_proposal_note", id: selected.id, note }, "note");
      setNote("");
      await load();
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Note could not be saved." });
    }
  };

  /**
   * Ticking several proposals and removing them together.
   *
   * Seventeen proposals written against companies that had never been
   * researched had to go one confirmation at a time, which is how a list of
   * things to clean up becomes a thing nobody cleans up.
   *
   * Only rows currently on screen can go, and they are named back before
   * anything happens, because "delete 24 proposals?" is not a question
   * anybody can answer.
   */
  const removeSelected = async () => {
    const targets = selection.selectedItems;
    if (!targets.length) return;
    const names = targets.slice(0, 8).map((item) => item.brand_name || item.title).join(", ");
    const rest = targets.length > 8 ? ` and ${targets.length - 8} more` : "";
    const confirmed = await appConfirm({
      title: `Delete ${targets.length} ${targets.length === 1 ? "proposal" : "proposals"}?`,
      message: `${names}${rest}. They are kept in the deleted records if you need them back.`,
      confirmLabel: `Delete ${targets.length}`,
      destructive: true,
    });
    if (!confirmed) return;
    setBusy("bulk-delete");
    try {
      const response = await fetch("/api/admin/deals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_proposals", ids: targets.map((item) => item.id) }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "They could not be deleted.");
      const removed = new Set<string>(json.ids || targets.map((item) => item.id));
      setProposals((items) => items.filter((item) => !removed.has(item.id)));
      selection.clear();
      if (removed.has(selectedId)) { setSelectedId(""); setDetailOpen(false); }
      setNotice({ tone: "success", text: `${removed.size} ${removed.size === 1 ? "proposal" : "proposals"} deleted.` });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "They could not be deleted." });
    } finally {
      setBusy("");
    }
  };

  const removeProposal = async () => {
    if (!selected || !(await appConfirm({ title: "Delete proposal?", message: `Delete the ${selected.brand_name} proposal? It is kept in the deleted records if you need it back.`, confirmLabel: "Delete proposal", destructive: true }))) return;
    try {
      await post({ action: "delete_proposal", id: selected.id }, "delete");
      setProposals((items) => items.filter((item) => item.id !== selected.id));
      setSelectedId(""); setDetailOpen(false);
      setNotice({ tone: "success", text: "Proposal deleted." });
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Proposal could not be deleted." });
    }
  };

  return (
    <main className="mx-auto max-w-[1600px] p-4 sm:p-7">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-[#0A4FE8]">Deals</p>
          <h1 className="mt-1 text-3xl font-bold text-[#07133B]">Proposals</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-500">Nine landscape slides, editable end to end, sent straight to the client and tracked through the funnel.</p>
        </div>
        <button onClick={() => setShowCreate((value) => !value)} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white">
          <Plus className="h-4 w-4" /> New proposal
        </button>
      </header>

      <PageNotice notice={notice} onDismiss={() => setNotice(null)} />

      {/* The company profile that can travel with any proposal. */}
      {/* Stacked on a phone, one row from the small breakpoint up.
          `flex-wrap` alone cannot do this: a `flex-1` column has a zero flex
          basis, so it adds nothing to the line and never pushes the buttons
          onto a row of their own. The buttons then take their full width and
          the file name is left with whatever is over, which on a 390px screen
          was 32 pixels. */}
      <section className="mb-6 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><FileText className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-[#07133B]">Company profile</p>
          <p className="truncate text-xs text-slate-500">
            {companyProfile
              ? `${companyProfile.file_name} · ${(companyProfile.size_bytes / (1024 * 1024)).toFixed(1)} MB · uploaded ${new Date(companyProfile.uploaded_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`
              : "Upload the CDS Space company profile (PDF) once. You can then attach it to any proposal you send."}
          </p>
        </div>
        </div>
        <input ref={profileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadCompanyProfile(file); }} />
        <div className="flex flex-wrap gap-2">
          {/* Its own page, with the document in a reader and a way to download
              or share it, rather than a file dropped into a tab. */}
          {companyProfile && (
            <Link href="/admin/deals/company-profile" className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
              <Eye className="h-4 w-4" /> View
            </Link>
          )}
          <button type="button" onClick={() => profileInput.current?.click()} disabled={Boolean(profileBusy)} className={`inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold disabled:opacity-60 ${companyProfile ? "border border-slate-200 text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]" : "bg-[#0A4FE8] text-white"}`}>
            {profileBusy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {companyProfile ? "Replace" : "Upload PDF"}
          </button>
          {companyProfile && (
            <button type="button" onClick={() => void removeCompanyProfile()} disabled={Boolean(profileBusy)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-rose-600 hover:border-rose-300 disabled:opacity-60" aria-label="Remove the company profile">
              {profileBusy === "remove" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            </button>
          )}
        </div>
      </section>

      {/* Nine small counters. Two to a row on a phone rather than one, so the
          funnel is still readable at a glance instead of a column nine cards
          long. Below 380px the shared mobile rules drop them to one. */}
      <section className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        <StageCard label="All open" total={proposals.filter((item) => item.stage !== "archived").length} value={0} active={stageFilter === "all"} onClick={() => setStageFilter("all")} />
        {OPEN_STAGES.map((stage) => (
          <StageCard
            key={stage}
            label={stage === "draft" ? "Editing" : PROPOSAL_STAGES.find((entry) => entry.key === stage)?.label || stage}
            total={funnel[stage]?.total || 0}
            value={funnel[stage]?.value || 0}
            active={stageFilter === stage}
            onClick={() => setStageFilter(stage)}
          />
        ))}
      </section>

      {showCreate && (
        <form onSubmit={generate} className="mb-6 rounded-[24px] border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <div className="mb-5 flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><Plus className="h-5 w-5" /></div>
            <div><h2 className="font-bold text-[#07133B]">Create a proposal</h2><p className="text-xs text-slate-400">Public website or social link is required.</p></div>
          </div>

          {/* Asked first, because it changes what the rest of the form produces.
              A standard proposal is written from the research. A Christmas
              offer starts from the approved seasonal copy and its discount
              tiers, which are a commercial commitment and are not generated. */}
          <div className="mb-5">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600">What kind of proposal is this?</span>
            <div className="grid gap-2 sm:grid-cols-2 sm:max-w-[560px]">
              {([
                ["standard", "Standard proposal", "Written from the research for this company.", FileText],
                ["xmas", "Christmas offer", "Corporate gifting and branded merchandise, up to 30% off bulk orders.", Gift],
              ] as const).map(([value, label, hint, Icon]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setForm((current) => ({ ...current, kind: value }))}
                  aria-pressed={form.kind === value}
                  className={`flex items-start gap-3 rounded-2xl border p-3.5 text-left transition ${
                    form.kind === value
                      ? "border-[#0A4FE8] bg-blue-50/60 shadow-sm"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <span className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
                    form.kind === value ? "bg-[#0A4FE8] text-white" : "bg-slate-100 text-slate-500"
                  }`}>
                    <Icon className="h-4 w-4" />
                  </span>
                  <span>
                    <span className="block text-sm font-semibold text-[#07133B]">{label}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Two ways in. Both end at the same fields, because the proposal is
              generated from the fields either way and nobody should have to
              trust a reading they have not seen. */}
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-slate-50 p-1 sm:w-[420px]">
            {([["brief", "Paste a brief", ListChecks], ["fields", "Enter details", SquarePen]] as const).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setCreateMode(mode)}
                className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold transition ${
                  createMode === mode ? "bg-white text-[#0A4FE8] shadow-sm" : "text-slate-500 hover:text-slate-700"
                }`}
              >
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>

          {createMode === "brief" ? (
            <div className="mb-5 rounded-2xl border border-blue-100 bg-blue-50/50 p-4">
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600">Paste the line from your research</span>
                <textarea
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                  rows={5}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-[#0A4FE8]"
                  placeholder={"Colgate Inn | https://www.innatcolgate.com/ | United States | Hotel, dining and event venue | Opportunity: Accommodation, dining, events and its anniversary story offer several campaign themes. | CDS Space solution: Create event branding, venue brochures, dining materials and anniversary campaign assets."}
                />
              </label>
              <p className="mt-2 text-xs text-slate-500">
                The company, their link, where they are, what they do, what is open to them and what we would do about it. Pipes, one per line or plain sentences all read the same.
              </p>
              <button
                type="button"
                onClick={readBrief}
                disabled={busy === "brief" || !brief.trim()}
                className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-60"
              >
                {busy === "brief" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ListChecks className="h-4 w-4" />} Read the brief
              </button>
            </div>
          ) : null}

          {briefRead && createMode === "fields" ? (
            <div className="mb-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              <p className="font-semibold text-[#07133B]">Read from the brief</p>
              <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                {briefRead.detected.sector ? <span><strong className="text-slate-500">Business:</strong> {briefRead.detected.sector}</span> : null}
                {briefRead.detected.location ? <span><strong className="text-slate-500">Where:</strong> {briefRead.detected.location}</span> : null}
              </p>
              {briefRead.detected.opportunity ? <p className="mt-1.5"><strong className="text-slate-500">Opportunity:</strong> {briefRead.detected.opportunity}</p> : null}
              {briefRead.detected.solution ? <p className="mt-1"><strong className="text-slate-500">What we would do:</strong> {briefRead.detected.solution}</p> : null}
              {briefRead.missing.length ? <p className="mt-2 text-rose-600">Still needed: {briefRead.missing.join(", ")}.</p> : null}
              <p className="mt-2 text-slate-400">Every field below is editable. The proposal is written from them, not from the brief.</p>
            </div>
          ) : null}

          {/* The checklist is the shortest path to a proposal: pick a prospect
              already researched and everything Deals knows about them lands in
              the form, still editable. */}
          <div className={`mb-5 rounded-2xl border border-blue-100 bg-blue-50/50 p-4 ${createMode === "brief" ? "hidden" : ""}`}>
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600">Start from the prospect checklist</span>
                <select
                  value={form.prospect_id}
                  onChange={(event) => applyProspect(event.target.value)}
                  className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]"
                >
                  <option value="">Not from the checklist, enter the details below</option>
                  {prospects.map((prospect) => (
                    <option key={prospect.id} value={prospect.id}>
                      {prospect.company_name ? `${prospect.company_name} · ${prospect.display_name}` : prospect.display_name}
                      {` (${PROSPECT_STATUS_LABEL[prospect.status] || prospect.status})`}
                    </option>
                  ))}
                </select>
              </label>
              <Link href="/admin/deals/prospects" className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8]">
                <Users className="h-4 w-4" /> Open checklist
              </Link>
            </div>
            {pickedProspect && (
              <div className="mt-3 space-y-2 text-xs text-slate-600">
                <p className="flex flex-wrap gap-x-3 gap-y-1">
                  {pickedProspect.email ? <span><strong className="text-slate-500">Email:</strong> {pickedProspect.email}</span> : null}
                  {pickedProspect.phone ? <span><strong className="text-slate-500">Phone:</strong> {pickedProspect.phone}</span> : null}
                  {pickedProspect.location ? <span><strong className="text-slate-500">Location:</strong> {pickedProspect.location}</span> : null}
                  {pickedProspect.follow_up_at ? <span><strong className="text-slate-500">Follow up:</strong> {when(pickedProspect.follow_up_at)}</span> : null}
                </p>
                {pickedProspect.research_brief ? (
                  <details className="rounded-xl border border-slate-200 bg-white p-3">
                    <summary className="cursor-pointer text-xs font-bold text-[#07133B]">Research brief from the checklist</summary>
                    <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-5 text-slate-600">{pickedProspect.research_brief}</pre>
                  </details>
                ) : <p className="text-slate-400">No research brief on this prospect yet.</p>}
                <p className="text-slate-400">The proposal stays linked to this prospect, so their chat in Sales Hub is tagged with its stage.</p>
              </div>
            )}
          </div>

          <div className={`grid gap-4 md:grid-cols-2 xl:grid-cols-3 ${createMode === "brief" ? "hidden" : ""}`}>
            <Field label="Brand name" required value={form.brand_name} onChange={(value) => setForm({ ...form, brand_name: value })} />
            <Field label="Website" type="url" placeholder="https://example.com" value={form.target_url} onChange={(value) => setForm({ ...form, target_url: value })} />
            <Field label="Social media link" type="url" placeholder="https://…" value={form.social_url} onChange={(value) => setForm({ ...form, social_url: value })} />
            <div>
              <Field label="Recipient email" type="email" value={form.recipient_email} onChange={(value) => setForm({ ...form, recipient_email: value })} />
              {/* Raising a proposal with no address to send it to is the usual
                  case, so the search sits with the field. */}
              <FindEmailButton
                className="mt-2"
                domain={form.target_url}
                companyName={form.brand_name}
                socials={[form.social_url]}
                known={form.recipient_email ? [form.recipient_email] : []}
                onPick={(email) => setForm((current) => ({ ...current, recipient_email: email }))}
                label="Find an address"
              />
            </div>
            <Field label="Proposal title" placeholder="Optional" value={form.title} onChange={(value) => setForm({ ...form, title: value })} />
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">Custom cover image (16:9)</span>
              <span className="flex h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm text-slate-500">
                <FileImage className="h-4 w-4" />
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setCover(event.target.files?.[0] || null)} className="min-w-0 text-xs" />
              </span>
            </label>
            <label className="md:col-span-2 xl:col-span-3">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">Aspect of the business we want to work on</span>
              <textarea required value={form.focus_area} onChange={(event) => setForm({ ...form, focus_area: event.target.value })} rows={3} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-[#0A4FE8]" placeholder="Describe the brand, communication, website, campaign, or identity opportunity." />
            </label>
          </div>
          {/* Hidden rather than unmounted while a brief is being pasted, so the
              required fields keep their values and the browser does not block
              submission on a control nobody can see. */}
          <button disabled={busy === "generate"} className={`mt-4 min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-60 ${createMode === "brief" ? "hidden" : "inline-flex"}`}>
            {busy === "generate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Generate proposal
          </button>
        </form>
      )}

      {/* The directory of proposals is a table, one row per proposal, grouped by
          the stage tabs above. Opening one is a popup over this list. */}
      <section className="overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <h2 className="text-sm font-bold text-[#07133B]">
            {stageFilter === "all" ? "All proposals" : `${PROPOSAL_STAGES.find((entry) => entry.key === stageFilter)?.label} proposals`}
            <span className="ms-2 font-semibold text-slate-400">({visible.length})</span>
          </h2>
          <label className="relative block w-full sm:w-72">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search brand, proposal or recipient"
              aria-label="Search proposals"
              className="h-10 w-full rounded-xl border border-slate-200 bg-white ps-9 pe-8 text-sm text-[#07133B] outline-none transition focus:border-[#0A4FE8]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear the search"
                className="absolute end-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </label>
        </div>
        {loading ? (
          <div className="grid place-items-center py-16"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
        ) : visible.length === 0 ? (
          <p className="px-5 py-14 text-center text-sm text-slate-400">
            {search.trim() ? `No proposal matches "${search.trim()}" in this view.` : "Nothing in this stage yet."}
          </p>
        ) : (
          <>
          <div className="px-5 pb-1">
            {/* Ticking several and acting on them together. The actions appear
                only once something is ticked, so the ordinary view is
                unchanged. */}
            <BulkActionBar selection={selection} noun="proposal">
              <button
                type="button"
                onClick={removeSelected}
                disabled={busy === "bulk-delete"}
                className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
              >
                {busy === "bulk-delete" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                {busy === "bulk-delete" ? "Deleting..." : `Delete ${selection.selectedCount}`}
              </button>
            </BulkActionBar>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-sm">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
                <tr>
                  <th scope="col" className="w-10 ps-5 py-3">
                    <span className="sr-only">Select</span>
                  </th>
                  {([
                    ["brand", "Brand", "px-4 py-3", "start"],
                    ["title", "Proposal", "px-4 py-3", "start"],
                    ["stage", "Stage", "px-4 py-3", "start"],
                    ["recipient", "Recipient", "px-4 py-3", "start"],
                    ["value", "Value", "px-4 py-3", "end"],
                    ["engagement", "Sent / opened", "px-4 py-3", "end"],
                    ["activity", "Last activity", "px-4 py-3", "start"],
                  ] as Array<[SortColumn, string, string, "start" | "end"]>).map(([column, label, padding, align]) => {
                    const active = sort.column === column;
                    return (
                      <th key={column} scope="col" className={`${padding} ${align === "end" ? "text-right" : ""}`}
                        aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
                        <button
                          type="button"
                          onClick={() => toggleSort(column)}
                          title={`Sort by ${label.toLowerCase()}`}
                          className={`inline-flex items-center gap-1 rounded transition hover:text-[#0A4FE8] ${align === "end" ? "flex-row-reverse" : ""} ${active ? "text-[#0A4FE8]" : ""}`}
                        >
                          {label}
                          {active
                            ? (sort.direction === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)
                            : <ChevronsUpDown className="h-3 w-3 text-slate-300" />}
                        </button>
                      </th>
                    );
                  })}
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((proposal) => (
                  <tr
                    key={proposal.id}
                    onClick={() => openProposal(proposal.id)}
                    tabIndex={0}
                    role="button"
                    aria-label={`Open the ${proposal.brand_name} proposal`}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProposal(proposal.id); } }}
                    className={`cursor-pointer align-middle focus:outline-none ${selection.isSelected(proposal.id) ? "bg-blue-50" : "hover:bg-blue-50/60 focus:bg-blue-50/60"}`}
                  >
                    <td className="w-10 ps-5 py-3" onClick={(event) => event.stopPropagation()}>
                      <BulkRowCheckbox
                        checked={selection.isSelected(proposal.id)}
                        onChange={() => selection.toggle(proposal.id)}
                        label={proposal.brand_name || proposal.title || "this proposal"}
                      />
                    </td>
                    <td className="px-4 py-3 font-semibold text-[#07133B]">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        {proposal.brand_name}
                        {/* A proposal written from a register row that was
                            never researched has nothing behind it. Said on
                            the row, because it looks like every other one. */}
                        {proposal.research_state === "unresearched" && (
                          <span
                            title="The company behind this was never researched, so the proposal has nothing behind it. Worth deleting."
                            className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800"
                          >
                            <AlertTriangle className="h-3 w-3" /> not researched
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="max-w-[280px] truncate px-4 py-3 text-slate-600">{proposal.title}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold ${STAGE_TONE[proposal.stage]}`}>
                        {sentenceCase(proposal.stage === "draft" ? "editing" : proposal.stage)}
                      </span>
                    </td>
                    <td className="max-w-[200px] truncate px-4 py-3 text-slate-500">{proposal.recipient_email || "Not set"}</td>
                    <td className="px-4 py-3 text-right text-slate-600">{proposal.deal_value ? money(proposal.deal_value) : "-"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-slate-500">
                      <span className="inline-flex items-center gap-1"><Send className="h-3 w-3" />{proposal.send_count || 0}</span>
                      <span className="ms-3 inline-flex items-center gap-1"><Eye className="h-3 w-3" />{proposal.view_count || 0}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{when(proposal.last_viewed_at || proposal.last_sent_at || proposal.updated_at)}</td>
                    <td className="px-5 py-3 text-right">
                      <span className="inline-flex items-center gap-2">
                        {/* Stops the row's own click, which would open the
                            editor instead. */}
                        <button
                          type="button"
                          onClick={(event) => { event.stopPropagation(); setCompanyFor(proposal.id); }}
                          title={`What we know about ${proposal.brand_name}: their website, social accounts and the research findings`}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 transition hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                        >
                          <Search className="h-3.5 w-3.5" /> See details
                        </button>
                        {/* Only a proposal that has actually gone out has a
                            last email to repeat, so the button is absent
                            rather than present and refusing. */}
                        {proposal.last_sent_at && (
                          <button
                            type="button"
                            onClick={(event) => { event.stopPropagation(); void resendProposal(proposal); }}
                            disabled={busy === `resend:${proposal.id}`}
                            title={`Send the same email again to ${proposal.last_send?.to?.join(", ") || proposal.recipient_email || "the last recipient"}, with the same subject and content`}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-600 transition hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-60"
                          >
                            {busy === `resend:${proposal.id}`
                              ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              : <RotateCw className="h-3.5 w-3.5" />} Resend
                          </button>
                        )}
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0A4FE8]">Open <ChevronRight className="h-3.5 w-3.5" /></span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </section>

      {companyFor && (
        <CompanyDetailsModal proposalId={companyFor} onClose={() => setCompanyFor(null)} />
      )}

      {detailOpen && selected && editor && (
        <div
          className="layer-modal-top fixed inset-0 flex items-end justify-center bg-[#07133B]/60 p-3 backdrop-blur-sm sm:items-center sm:p-6"
          onMouseDown={(event) => { if (event.currentTarget === event.target) closeProposal(); }}
        >
          <div role="dialog" aria-modal="true" aria-label={`${selected.brand_name} proposal`} className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-[0_28px_80px_rgba(7,19,59,0.28)]">
            <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-7">

          <section className="min-w-0">
            <div className="mb-6 flex flex-col gap-3 border-b border-slate-100 pb-5 lg:flex-row lg:items-start lg:justify-between">
              <div className="min-w-0 flex-1 lg:pt-0.5">
                <p className="text-[11px] font-semibold text-[#0A4FE8]">{selected.brand_name}</p>
                <h2 className="mt-1 truncate text-base font-semibold leading-6 text-[#07133B] sm:text-lg">{editor.title}</h2>
                <p className={`mt-0.5 text-[11px] ${saveState === "error" ? "text-rose-600" : "text-slate-400"}`}>
                  {saveState === "saving" ? "Saving…" : saveState === "error" ? "Autosave failed. Edit again to retry." : "All changes saved"}
                  {selected.last_viewed_at ? ` · last opened ${when(selected.last_viewed_at)}` : ""}
                </p>
              </div>
              <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:shrink-0 lg:flex-nowrap">
                <select value={selected.stage} onChange={(event) => setStage(event.target.value)} disabled={busy === "stage"} className="h-9 min-w-28 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-semibold text-[#07133B]">
                  {PROPOSAL_STAGES.map((stage) => <option key={stage.key} value={stage.key}>{stage.label}</option>)}
                  <option value="archived">Archived</option>
                </select>
                <Link href={`/proposal/${selected.public_token}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-semibold text-slate-600"><ExternalLink className="h-3.5 w-3.5" /> Link</Link>
                <a href={`/api/admin/deals/proposals/${selected.id}/pdf${lang === "en" ? "" : `?lang=${encodeURIComponent(lang)}`}`} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-2.5 text-xs font-semibold text-slate-600"><Download className="h-3.5 w-3.5" /> PDF</a>
                <button type="button" onClick={removeProposal} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 px-2.5 text-xs font-semibold text-rose-600"><Trash2 className="h-3.5 w-3.5" /> Delete</button>
                <button type="button" onClick={closeProposal} aria-label="Close proposal" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-slate-200 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>
              </div>
            </div>

            {/* Two groups rather than one wrapping row. The tabs and the
                actions each keep their own line on a phone, and `ms-auto` on
                the action group holds the desktop layout without leaving a
                gap in the middle of a wrapped line. */}
            <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="flex flex-wrap items-center gap-2">
                {(["edit", "preview", "activity"] as const).map((key) => (
                  <button key={key} onClick={() => setTab(key)} className={`h-9 rounded-xl px-4 text-sm font-semibold capitalize ${tab === key ? "bg-[#0A4FE8] text-white" : "bg-slate-100 text-slate-600"}`}>{key}</button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:ms-auto">
                {/* Sending works from any tab: the preview is often where the
                    decision to send is made. */}
                {selected.last_sent_at && (
                  <button type="button" onClick={() => void resendProposal(selected)} disabled={busy === `resend:${selected.id}`} title="Send the last proposal email again, to the same people"
                    className="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-60">
                    {busy === `resend:${selected.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />} Resend last email
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setRegenerateOpen((open) => !open)}
                  title="Replace every slide with one written from a new brief"
                  className="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                >
                  <RotateCw className="h-4 w-4" /> Write it again
                </button>
                <button type="button" onClick={() => void openSend()} className="inline-flex h-9 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#083EC0]">
                  <Send className="h-4 w-4" /> Send to client
                </button>
              </div>
            </div>

            {/* Replacing the brief rather than editing the slides. When the
                brief was wrong, every slide is wrong together, and fixing
                them one at a time is slower than starting over. */}
            {regenerateOpen && (
              <section className="mb-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="text-sm font-semibold text-[#07133B]">Write this proposal again</h3>
                <p className="mt-1 text-xs text-slate-500">
                  Paste the new brief. Every slide is replaced by one written from it. The link you have already shared
                  keeps working, and so does the view history, but anything typed into the current slides is lost.
                </p>
                <textarea
                  rows={5}
                  value={regenerateBrief}
                  onChange={(event) => setRegenerateBrief(event.target.value)}
                  placeholder={`${selected.brand_name}, their website address, and what we would do for them and why it matters to their business.`}
                  className="mt-3 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm leading-6 outline-none focus:border-[#0A4FE8]"
                />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void regenerate()}
                    disabled={busy === "regenerate" || regenerateBrief.trim().length < 12}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#083EC0] disabled:opacity-50"
                  >
                    {busy === "regenerate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
                    {busy === "regenerate" ? "Writing it again..." : "Write it again"}
                  </button>
                  <button type="button" onClick={() => { setRegenerateOpen(false); setRegenerateBrief(""); }} className="text-sm font-semibold text-slate-500 hover:text-slate-700">
                    Cancel
                  </button>
                </div>
              </section>
            )}

            {tab === "edit" && (
              <ProposalFieldRewriteContext.Provider value={{ activePath: rewritingField, rewrite: rewriteField }}>
              <div className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <Field label="Proposal title" value={editor.title} onChange={(value) => setEditor({ ...editor, title: value })} rewritePath="proposal.title" />
                  <Field label="Recipient email" type="email" value={editor.recipient_email} onChange={(value) => setEditor({ ...editor, recipient_email: value })} />
                  <Field label="Deal value" type="number" value={editor.deal_value} onChange={(value) => setEditor({ ...editor, deal_value: value })} />
                  <Field label="Expected close" type="date" value={editor.expected_close_on} onChange={(value) => setEditor({ ...editor, expected_close_on: value })} />
                </div>
                <Area label="Project focus and intended outcome" rows={4} value={editor.focus_area} onChange={(value) => setEditor({ ...editor, focus_area: value })} rewritePath="proposal.focus_area" />

                <Panel title="1 · Title slide">
                  <Field label="Deck title" value={editor.deck.cover.title} onChange={(value) => patchDeck({ cover: { ...editor.deck.cover, title: value } })} rewritePath="cover.title" />
                  <Field label="Subtitle" value={editor.deck.cover.subtitle} onChange={(value) => patchDeck({ cover: { ...editor.deck.cover, subtitle: value } })} rewritePath="cover.subtitle" />
                  <Field label="Prepared for" value={editor.deck.cover.prepared_for} onChange={(value) => patchDeck({ cover: { ...editor.deck.cover, prepared_for: value } })} />
                </Panel>

                <Panel title="2 · Who we are">
                  <Field label="Heading" value={editor.deck.who_we_are.heading} onChange={(value) => patchDeck({ who_we_are: { ...editor.deck.who_we_are, heading: value } })} rewritePath="who_we_are.heading" />
                  <Area label="Paragraphs (one per line)" rows={5} value={editor.deck.who_we_are.body.join("\n")} onChange={(value) => patchDeck({ who_we_are: { ...editor.deck.who_we_are, body: value.split("\n").map((item) => item.trim()).filter(Boolean) } })} rewritePath="who_we_are.body" />
                </Panel>

                <Panel title="3 · The big picture">
                  <Field label="Heading" value={editor.deck.big_picture.heading} onChange={(value) => patchDeck({ big_picture: { ...editor.deck.big_picture, heading: value } })} rewritePath="big_picture.heading" />
                  <Area label="Intro" value={editor.deck.big_picture.intro} onChange={(value) => patchDeck({ big_picture: { ...editor.deck.big_picture, intro: value } })} rewritePath="big_picture.intro" />
                  <Points label="Desired outcomes" items={editor.deck.big_picture.outcomes} max={4} rewriteBase="big_picture.outcomes" onChange={(outcomes) => patchDeck({ big_picture: { ...editor.deck.big_picture, outcomes } })} />
                </Panel>

                {/* No longer a page of its own. These problems are what the
                    process table's Problem column is written from, so they are
                    still worth getting right, and are still this client's own
                    difficulty rather than a generic list. */}
                <Panel title="Their problem, as the process table states it">
                  <Field label="Heading" value={editor.deck.rewind.heading} onChange={(value) => patchDeck({ rewind: { ...editor.deck.rewind, heading: value } })} rewritePath="rewind.heading" />
                  <Area label="Intro" value={editor.deck.rewind.intro} onChange={(value) => patchDeck({ rewind: { ...editor.deck.rewind, intro: value } })} rewritePath="rewind.intro" />
                  <Area label="Problems (one per line)" rows={5} value={editor.deck.rewind.problems.join("\n")} onChange={(value) => patchDeck({ rewind: { ...editor.deck.rewind, problems: value.split("\n").map((item) => item.trim()).filter(Boolean) } })} rewritePath="rewind.problems" />
                </Panel>

                <Panel title="4 · The opportunities">
                  <Field label="Heading" value={editor.deck.opportunities.heading} onChange={(value) => patchDeck({ opportunities: { ...editor.deck.opportunities, heading: value } })} rewritePath="opportunities.heading" />
                  <Area label="Intro" value={editor.deck.opportunities.intro} onChange={(value) => patchDeck({ opportunities: { ...editor.deck.opportunities, intro: value } })} rewritePath="opportunities.intro" />
                  <Points
                    label="Opportunities"
                    items={editor.deck.opportunities.items}
                    max={4}
                    withValue
                    rewriteBase="opportunities.items"
                    onChange={(items) => patchDeck({ opportunities: { ...editor.deck.opportunities, items: items as any } })}
                  />
                </Panel>

                <Panel title="5 · Our process">
                  <p className="text-xs text-slate-400">The five stages, the problem column, and the payoff column are fixed CDS Space material and render exactly as approved. Only the framing below is editable.</p>
                  <Field label="Heading" value={editor.deck.process.heading} onChange={(value) => patchDeck({ process: { ...editor.deck.process, heading: value } })} rewritePath="process.heading" />
                  <Field label="Intro" value={editor.deck.process.intro} onChange={(value) => patchDeck({ process: { ...editor.deck.process, intro: value } })} rewritePath="process.intro" />
                  <Area label="Duration note" value={editor.deck.process.duration_note} onChange={(value) => patchDeck({ process: { ...editor.deck.process, duration_note: value } })} rewritePath="process.duration_note" />
                </Panel>

                <Panel title="6 · The payoff">
                  <Field label="Heading" value={editor.deck.payoff.heading} onChange={(value) => patchDeck({ payoff: { ...editor.deck.payoff, heading: value } })} rewritePath="payoff.heading" />
                  <Area label="Intro" value={editor.deck.payoff.intro} onChange={(value) => patchDeck({ payoff: { ...editor.deck.payoff, intro: value } })} rewritePath="payoff.intro" />
                  <Area label="Payoff items (one per line, up to eight)" rows={8} value={editor.deck.payoff.items.join("\n")} onChange={(value) => patchDeck({ payoff: { ...editor.deck.payoff, items: value.split("\n").map((item) => item.trim()).filter(Boolean).slice(0, 8) } })} rewritePath="payoff.items" />
                </Panel>

                <Panel title="7 · Kickoff">
                  <Field label="Heading" value={editor.deck.kickoff.heading} onChange={(value) => patchDeck({ kickoff: { ...editor.deck.kickoff, heading: value } })} rewritePath="kickoff.heading" />
                  <Area label="Intro" value={editor.deck.kickoff.intro} onChange={(value) => patchDeck({ kickoff: { ...editor.deck.kickoff, intro: value } })} rewritePath="kickoff.intro" />
                  <Points label="Five steps" items={editor.deck.kickoff.steps} max={5} rewriteBase="kickoff.steps" onChange={(steps) => patchDeck({ kickoff: { ...editor.deck.kickoff, steps } })} />
                </Panel>

                <Panel title="8 · Call to action">
                  <Field label="Heading" value={editor.deck.cta.heading} onChange={(value) => patchDeck({ cta: { ...editor.deck.cta, heading: value } })} rewritePath="cta.heading" />
                  <Area label="Body" value={editor.deck.cta.body} onChange={(value) => patchDeck({ cta: { ...editor.deck.cta, body: value } })} rewritePath="cta.body" />
                  <Field label="Button label" value={editor.deck.cta.primary_label} onChange={(value) => patchDeck({ cta: { ...editor.deck.cta, primary_label: value } })} rewritePath="cta.primary_label" />
                  <p className="text-xs text-slate-400">Every proposal points at {editor.deck.cta.primary_url} and {editor.deck.cta.email}.</p>
                </Panel>

                <Panel title="Internal note">
                  <Area label="Only your team sees this" value={editor.client_note} onChange={(value) => setEditor({ ...editor, client_note: value })} />
                </Panel>

              </div>
              </ProposalFieldRewriteContext.Provider>
            )}

            {tab === "preview" && (
              <div className="space-y-3">
                <p className="rounded-2xl bg-blue-50 px-4 py-3 text-xs text-slate-600">
                  {lang === "en" ? (
                    <>
                      <strong className="text-[#07133B]">Editable.</strong> Click any text on a slide and type. Enter or clicking away saves it, Escape puts it back.
                      Adding and removing list items, and the cover image, stay on the Edit tab.
                    </>
                  ) : (
                    <>
                      <strong className="text-[#07133B]">Shown in your selected language.</strong> This is how the client reads it, and the PDF downloads the same way.
                      The saved proposal stays in English, so switch back to English to edit it.
                    </>
                  )}
                </p>
                <div className="rounded-2xl bg-[#EEF3FC] p-3 sm:p-5">
                  {lang === "en" ? (
                    <ProposalEditProvider onChange={editSlide} onInsert={insertSlideItem} onRemove={removeSlideItem}>
                      <ProposalKindProvider kind={proposalKind(selected.kind)}>
                        <ProposalDeckView deck={editor.deck} brandName={selected.brand_name} createdAt={selected.created_at} coverUrl={selected.cover_preview_url || null} />
                      </ProposalKindProvider>
                    </ProposalEditProvider>
                  ) : translating && !translatedDeck ? (
                    <div className="grid min-h-48 place-items-center text-sm text-slate-500"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
                  ) : (
                    <ProposalKindProvider kind={proposalKind(selected.kind)}>
                      <ProposalDeckView deck={translatedDeck || editor.deck} brandName={selected.brand_name} createdAt={selected.created_at} coverUrl={selected.cover_preview_url || null} />
                    </ProposalKindProvider>
                  )}
                </div>
              </div>
            )}

            {tab === "activity" && (
              <div className="space-y-5">
                <ProposalVisitsPanel proposalId={selected.id} sends={selected.send_count || 0} lastSent={selected.last_sent_at || null} />
                <div className="rounded-2xl border border-slate-200 p-4">
                  <h3 className="text-sm font-bold text-[#07133B]">Add a note</h3>
                  <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-[#0A4FE8]" placeholder="Call summary, objection, next step…" />
                  <button type="button" onClick={addNote} disabled={busy === "note" || !note.trim()} className="mt-2 inline-flex h-10 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-60">Save note</button>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4">
                  <h3 className="text-sm font-bold text-[#07133B]">Timeline</h3>
                  {selectedEvents.length === 0 ? <p className="mt-3 text-sm text-slate-400">No activity recorded yet.</p> : (
                    <ol className="mt-3 space-y-3">
                      {collapseViews(selectedEvents).map((event) => (
                        <li key={event.id} className="flex gap-3 text-sm">
                          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#0A4FE8]" />
                          <span className="min-w-0">
                            <strong className="text-[#07133B]">{event.event_type === "viewed" ? (event.count > 1 ? `Opened ${event.count} times` : "Opened") : event.event_type === "sent" && String(event.detail || "").startsWith("Resent") ? "Resent" : sentenceCase(event.event_type.replace(/_/g, " "))}</strong>
                            {event.event_type !== "viewed" && event.detail ? <span className="text-slate-600"> · {String(event.detail).replace(/^Resent · /, "")}</span> : null}
                            <span className="block text-xs text-slate-400">{event.count > 1 ? `${when(event.first_at)} to ${when(event.created_at)}` : when(event.created_at)}{event.actor ? ` · ${event.actor}` : ""}</span>
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
                {selected.sources?.length > 0 && (
                  <div className="rounded-2xl bg-slate-50 p-4">
                    <h3 className="text-sm font-bold text-[#07133B]">Evidence sources</h3>
                    <div className="mt-3 space-y-2">
                      {selected.sources.map((source, index) => (
                        // `truncate` on the row itself cannot clip the text,
                        // because the text is a flex item of its own. The
                        // ellipsis has to sit on a span that can shrink, or a
                        // long source URL widens the card.
                        <a key={`${source.url}-${index}`} href={source.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-xs font-medium text-[#0A4FE8] hover:underline">
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 truncate">{source.title || source.url}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
            </div>
          </div>
        </div>
      )}

      {sendOpen && selected && editor && (
        // Above the proposal drawer (layer-modal-top), which it opens from.
        <div className="layer-popover fixed inset-0 flex items-center justify-center overflow-y-auto bg-slate-950/45 p-3 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget && busy !== "send") setSendOpen(false); }}>
          {/* No vertical auto margin on a phone. The shared mobile rules sit
              this sheet on the bottom edge and round only its top corners, and
              an auto block margin would re-centre it against them, leaving a
              square-bottomed panel floating in the middle. */}
          <div role="dialog" aria-modal="true" aria-label="Send to the client" className="my-0 flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl sm:my-auto">
            <div className="flex items-start gap-3 border-b border-slate-100 px-5 py-4">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><Mail className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <h2 className="text-[17px] font-semibold text-[#07133B]">Send to the client</h2>
                <p className="truncate text-xs text-slate-500">{selected.brand_name} · {editor.title || selected.title}</p>
              </div>
              <button type="button" onClick={() => setSendOpen(false)} disabled={busy === "send"} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            {/* Email, or their own inbox. The same proposal either way. */}
            {/* A scrolling strip rather than a wrapping one: a tab that wraps
                to a second line takes its underline with it. */}
            <div className="flex gap-1 overflow-x-auto border-b border-slate-100 px-5 pt-1">
              {([["email", "Email", Mail], ["direct", "WhatsApp and DMs", MessageCircle]] as const).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => { setSendTab(key); if (key === "direct" && !outreachLoaded) void loadOutreach(true); }}
                  className={`-mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm ${sendTab === key ? "border-[#0A4FE8] font-semibold text-[#0A4FE8]" : "border-transparent text-slate-500 hover:text-[#07133B]"}`}
                >
                  <Icon className="h-4 w-4" /> {label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
                {sendTab === "email" ? (
                <div className="p-5">
                <p className="mt-1 text-xs text-slate-500">Sent in the CEO&apos;s name with the branded link and the PDF download. Sending moves the proposal to Sent.</p>
                {/* Two separate choices, side by side, because they answer
                    different questions: whether the proposal travels as a file
                    as well as a link, and whether the company profile rides
                    along with it. */}
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={attachProposal}
                    onChange={(event) => setAttachProposal(event.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#0A4FE8]"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-[#07133B]"><FileText className="h-3.5 w-3.5 text-[#0A4FE8]" /> Attach the proposal as a PDF</span>
                    <span className="block text-xs text-slate-500">
                      {attachProposal
                        ? "They get the file and the link, and can read it whichever way suits them."
                        : "The email carries the link only. Untick this and a reader who will not open a link has nothing to read."}
                    </span>
                  </span>
                </label>
                <label className={`mt-2 flex items-start gap-2.5 rounded-xl border bg-white px-3 py-2.5 ${companyProfile ? "cursor-pointer border-slate-200" : "border-dashed border-slate-200 opacity-80"}`}>
                  <input
                    type="checkbox"
                    checked={attachProfile && Boolean(companyProfile)}
                    disabled={!companyProfile}
                    onChange={(event) => setAttachProfile(event.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#0A4FE8]"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-[#07133B]"><Paperclip className="h-3.5 w-3.5 text-[#0A4FE8]" /> Attach our company profile</span>
                    <span className="block text-xs text-slate-500">
                      {companyProfile
                        ? attachProfile
                          ? `${companyProfile.file_name} goes with it${attachProposal ? ", so the email carries two PDFs" : ""}.`
                          : `Send ${companyProfile.file_name} alongside the proposal.`
                        : "Upload the company profile at the top of this page to attach it."}
                    </span>
                  </span>
                </label>
                <div className="mt-3 space-y-3">
                  <EmailChips label="To" values={sendTo} onChange={setSendTo} placeholder="client@company.com" busy={loadingRecipients} hint={loadingRecipients ? "Finding every address on file for this company..." : knownRecipients.length > 1 ? `${knownRecipients.length} addresses on file for this company are filled in. Remove any you do not want.` : "Add as many addresses as the company uses."} labels={Object.fromEntries(knownRecipients.map((entry) => [entry.email, entry.label]))} />
                  {/* The search sits with the field it fills. Looking for an
                      address is something somebody does because the box in
                      front of them is empty, and sending them to another
                      screen to do it is how a proposal goes out to whatever
                      address happened to be on file. */}
                  <FindEmailButton
                    domain={searchTargets.website}
                    companyName={selected.brand_name}
                    socials={searchTargets.socials}
                    known={sendTo}
                    onPick={(email) => setSendTo((current) => (current.includes(email) ? current : [...current, email]))}
                    label="Search for an address"
                  />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <EmailChips label="CC" values={sendCc} onChange={setSendCc} placeholder="Copy someone in" />
                    <EmailChips label="BCC" values={sendBcc} onChange={setSendBcc} placeholder="Hidden copy" />
                  </div>
                </div>
                <div className="mt-3">
                  <span className="mb-1.5 block text-xs text-slate-500">Type of email</span>
                  <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Type of email">
                    {SEND_STYLES.map((option) => {
                      const active = sendStyle === option.key;
                      return (
                        <button
                          key={option.key}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => chooseSendStyle(option.key)}
                          className={`rounded-xl border p-3 text-start transition ${active ? "border-[#0A4FE8] bg-blue-50/70" : "border-slate-200 bg-white hover:border-blue-200"}`}
                        >
                          <span className={`block text-sm font-semibold ${active ? "text-[#0A4FE8]" : "text-[#07133B]"}`}>{option.label}</span>
                          <span className="mt-0.5 block text-[11.5px] leading-snug text-slate-500">{option.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                  {sendStyle === "recommended" && firstEmailSource === "written" && (
                    <p className="mt-1.5 text-[11.5px] text-slate-500">No first email has been researched for this company, so this one was written from the proposal.</p>
                  )}
                </div>

                {/* The subject decides whether any of the rest is read. It is
                    written with the opening and stays editable. */}
                <div className="mt-3">
                  <label className="block">
                    <span className="mb-1.5 block text-xs text-slate-500">Subject line</span>
                    <input
                      value={sendSubject}
                      onChange={(event) => setSendSubject(event.target.value)}
                      maxLength={160}
                      placeholder={busy === "draft-message" ? "Writing a subject from this proposal..." : "Written for you when you draft the opening. Edit it freely."}
                      className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
                    />
                  </label>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {sendSubject.trim()
                      ? `${sendSubject.trim().length} characters. Most inboxes show about 45 on a phone.`
                      : "Left blank, the proposal's own subject is used."}
                  </p>
                </div>

                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-500">{sendStyle === "recommended" ? "Message for the email" : "Opening line for the email"}</span>
                  <button
                    type="button"
                    onClick={() => void draftSendMessage()}
                    disabled={busy === "draft-message"}
                    title={sendStyle === "recommended" && firstEmailSource === "research" ? "Go back to the first email on the company's details page" : "Draft an opening line from this proposal"}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#0A4FE8] hover:bg-blue-50 disabled:opacity-60"
                  >
                    {busy === "draft-message" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PenLine className="h-3.5 w-3.5" />}
                    {sendStyle === "recommended" && firstEmailSource === "research" ? "Reset to recommended" : sendMessage ? "Rewrite with AI" : "Write with AI"}
                  </button>
                </div>
                <textarea value={sendMessage} onChange={(event) => setSendMessage(event.target.value)} rows={sendStyle === "recommended" ? 7 : 3} placeholder={busy === "draft-message" ? "Writing this from the proposal..." : "This is written for you from the proposal. Edit it or rewrite it with AI."} className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-[#0A4FE8]" />
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-xs text-slate-500">Recipient&apos;s name <span className="text-slate-400">(optional)</span></span>
                    <input value={sendRecipientName} onChange={(event) => setSendRecipientName(event.target.value)} placeholder={`Greets "${selected?.brand_name || "the brand"} team" if left empty`} className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]" />
                  </label>
                  <div>
                    <span className="mb-1.5 block text-xs text-slate-500">Picture above the email <span className="text-slate-400">(optional)</span></span>
                    <input ref={emailCoverInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadEmailCover(file); }} />
                    {emailCover ? (
                      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-1.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={emailCover.previewUrl} alt="Email cover" className="h-8 w-14 rounded-md object-cover" />
                        <button type="button" onClick={() => emailCoverInput.current?.click()} className="text-xs font-semibold text-slate-600 hover:text-[#0A4FE8]">Replace</button>
                        <button type="button" onClick={() => setEmailCover(null)} className="text-xs font-semibold text-rose-600">Remove</button>
                      </div>
                    ) : (
                      <button type="button" onClick={() => emailCoverInput.current?.click()} disabled={uploadingEmailCover} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white text-xs font-semibold text-slate-500 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50">
                        {uploadingEmailCover ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileImage className="h-4 w-4" />} {uploadingEmailCover ? "Uploading..." : "Add a picture"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
                ) : (
                <div className="p-5">
                  <p className="text-xs text-slate-500">
                    The same proposal, written for a chat window. Open a conversation and the message is copied ready to paste; WhatsApp carries it in for you.
                  </p>

                  <div className="mt-3 flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-500">Message</span>
                    <button
                      type="button"
                      onClick={() => void loadOutreach(true)}
                      disabled={busy === "write-dm"}
                      title="Write this message again from the proposal"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#0A4FE8] hover:bg-blue-50 disabled:opacity-60"
                    >
                      {busy === "write-dm" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PenLine className="h-3.5 w-3.5" />}
                      {outreachMessage ? "Rewrite with AI" : "Write with AI"}
                    </button>
                  </div>
                  <textarea
                    value={outreachMessage}
                    onChange={(event) => setOutreachMessage(event.target.value)}
                    rows={5}
                    placeholder={busy === "write-dm" ? "Writing a message from this proposal..." : "A short message is written for you. Edit it freely."}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-[#0A4FE8]"
                  />
                  {outreachLink && (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      The proposal link is added on its own line: {outreachLink}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void copyOutreach("message", outreachText)}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                  >
                    {copiedKey === "message" ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === "message" ? "Copied" : "Copy message with the link"}
                  </button>

                  <div className="mt-5">
                    <h3 className="text-sm font-semibold text-[#07133B]">Their WhatsApp number</h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Paste the number from their site, their Facebook page or their letterhead. It opens in your own WhatsApp with the message ready.
                    </p>
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                      <input
                        value={waNumber}
                        onChange={(event) => setWaNumber(event.target.value)}
                        inputMode="tel"
                        placeholder="+1 952 925 3878"
                        className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8] sm:w-auto sm:min-w-[200px] sm:flex-1"
                      />
                      {typedWhatsApp ? (
                        <button
                          type="button"
                          onClick={() => openChannel(typedWhatsApp)}
                          className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white"
                        >
                          <MessageCircle className="h-4 w-4" /> Message {typedWhatsApp.handle} on WhatsApp
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">{waNumber.trim() ? "Not a number WhatsApp can open yet. Include the country code." : "With the country code, or a local number if their country is known."}</span>
                      )}
                    </div>
                  </div>

                  <div className="mt-5">
                    <h3 className="text-sm font-semibold text-[#07133B]">Where to send it</h3>
                    {busy === "outreach" || busy === "write-dm" ? (
                      <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Gathering their number and accounts</p>
                    ) : outreachChannels.length ? (
                      <>
                        <p className="mt-0.5 text-xs text-slate-500">
                          Check each account is really theirs before you write. Research finds these; it does not confirm them.
                        </p>
                        <ul className="mt-2.5 space-y-2">
                          {outreachChannels.map((channel) => (
                            // Stacked on a phone, one row from the small
                            // breakpoint up. The handle column is `flex-1`, so
                            // it has a zero flex basis and the row would never
                            // wrap: the two buttons would take their full width
                            // and leave a long handle a few pixels to show in.
                            <li key={channel.key} className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 sm:flex-row sm:items-center">
                              <span className="flex min-w-0 flex-1 items-center gap-3">
                                <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${CHANNEL_TONE[channel.platform] || "bg-slate-100 text-slate-500"}`}>
                                  {channelIcon(channel.platform)}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-semibold text-[#07133B]">{channel.label}</span>
                                  <span className="block truncate text-xs text-slate-500">{channel.handle} · {channel.source}</span>
                                </span>
                              </span>
                              <span className="flex flex-wrap items-center gap-1.5">
                                <a
                                  href={channel.profileUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" /> Visit
                                </a>
                                <button
                                  type="button"
                                  onClick={() => openChannel(channel)}
                                  title={channel.messageUrl ? `Open the conversation on ${channel.label}` : `Open ${channel.label} and paste the message`}
                                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0A4FE8] px-3 text-xs font-semibold text-white"
                                >
                                  {copiedKey === channel.key ? <Check className="h-3.5 w-3.5" /> : <Send className="h-3.5 w-3.5" />}
                                  {channel.messageUrl ? "Message" : "Open and paste"}
                                </button>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <p className="mt-2 rounded-xl border border-dashed border-slate-200 px-3 py-3 text-xs text-slate-500">
                        No number or social account is on file for {selected.brand_name}. Add them on the prospect, or run the research pass, and they appear here.
                      </p>
                    )}
                  </div>
                </div>
                )}
            </div>
            {sendTab === "email" && (
            <div className="border-t border-slate-100 bg-slate-50/70 px-5 pt-4">
              {clockLoaded ? <BusinessHoursBadge clock={recipientClock} /> : <p className="inline-flex items-center gap-1.5 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking their local time</p>}
            </div>
            )}
            {sendTab === "email" && pendingSend && (
              <div className="mx-5 mb-1 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#0A4FE8] bg-blue-50 px-3 py-2 text-xs">
                <span className="text-[#07133B]">
                  Waiting to go to {pendingSend.recipients.join(", ")} at {new Date(pendingSend.send_at).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} your time{pendingSend.reason ? `, ${pendingSend.reason.toLowerCase()}` : ""}.
                </span>
                <button type="button" onClick={() => void cancelScheduled(pendingSend)} disabled={busy === "schedule"} className="font-semibold text-rose-600 hover:underline disabled:opacity-50">Cancel</button>
              </div>
            )}
            {sendTab === "direct" ? (
            <div className="flex flex-col gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <p className="min-w-0 text-xs text-slate-500">
                {outreachChannels.length ? `${outreachChannels.length} ${outreachChannels.length === 1 ? "way" : "ways"} in. Opening one is noted on the timeline.` : "Nothing to message yet."}
              </p>
              <button type="button" onClick={() => setSendOpen(false)} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-5 text-sm font-semibold text-slate-600">Close</button>
            </div>
            ) : (
            <div className="flex flex-col gap-3 bg-slate-50/70 px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <p className="min-w-0 text-xs text-slate-500">{sendTo.length} {sendTo.length === 1 ? "recipient" : "recipients"}{sendCc.length ? ` · ${sendCc.length} CC` : ""}{sendBcc.length ? ` · ${sendBcc.length} BCC` : ""}{(() => { const n = (attachProposal ? 1 : 0) + (attachProfile && companyProfile ? 1 : 0); return n ? ` · ${n} ${n === 1 ? "PDF" : "PDFs"} attached` : " · no attachment"; })()}</p>
              <div className="flex flex-wrap items-center gap-2">
                {/* Offered only when there is a moment to wait for: the clock
                    already knows when they open, so the sender picks that hour
                    rather than working one out. */}
                {openingMoment && (
                  <button type="button" onClick={() => void scheduleProposal()} disabled={busy === "schedule" || !sendTo.length}
                    title={`Hold this proposal and send it at ${openingMoment.toLocaleString(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" })} your time, when ${recipientClock?.place} opens`}
                    className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-[#0A4FE8] px-4 text-sm font-semibold text-[#0A4FE8] disabled:opacity-60">
                    {busy === "schedule" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />}
                    Send when they open, {openingMoment.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}
                  </button>
                )}
                <button type="button" onClick={() => void sendProposal()} disabled={busy === "send" || !sendTo.length} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-60">
                  {busy === "send" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} {openingMoment ? "Send now" : "Send proposal"}
                </button>
              </div>
            </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

const CHANNEL_TONE: Record<string, string> = {
  whatsapp: "bg-emerald-50 text-emerald-600",
  instagram: "bg-pink-50 text-pink-600",
  facebook: "bg-blue-50 text-blue-600",
  linkedin: "bg-sky-50 text-sky-700",
  x: "bg-slate-900 text-white",
  youtube: "bg-red-50 text-red-600",
  tiktok: "bg-slate-100 text-slate-700",
};

function channelIcon(platform: string) {
  const className = "h-4 w-4";
  if (platform === "whatsapp") return <MessageCircle className={className} />;
  if (platform === "instagram") return <Instagram className={className} />;
  if (platform === "facebook") return <Facebook className={className} />;
  if (platform === "linkedin") return <Linkedin className={className} />;
  if (platform === "youtube") return <Youtube className={className} />;
  if (platform === "x") return <span className="text-xs font-bold">X</span>;
  return <Send className={className} />;
}

function StageCard({ label, total, value, active, onClick }: { label: string; total: number; value: number; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`rounded-2xl border p-3 text-left transition ${active ? "border-[#0A4FE8] bg-blue-50" : "border-slate-200 bg-white hover:border-blue-200"}`}>
      <span className="block text-xs font-semibold text-slate-500">{label}</span>
      <span className="mt-1 block text-2xl font-bold text-[#07133B]">{total}</span>
      {value ? <span className="block text-[11px] text-slate-400">{money(String(value))}</span> : null}
    </button>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details open className="rounded-2xl border border-slate-200 p-4">
      <summary className="cursor-pointer text-sm font-bold text-[#07133B]">{title}</summary>
      <div className="mt-4 space-y-3">{children}</div>
    </details>
  );
}

function RewriteFieldButton({ path, value, fieldLabel, className = "" }: { path: string; value: string; fieldLabel: string; className?: string }) {
  const { activePath, rewrite } = useContext(ProposalFieldRewriteContext);
  const running = activePath === path;
  return (
    <button
      type="button"
      aria-label={`Rewrite ${fieldLabel} with AI`}
      title={`Rewrite ${fieldLabel} with AI`}
      disabled={Boolean(activePath)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => rewrite(path, value)}
      className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-white px-1.5 text-[10px] font-semibold text-[#0A4FE8] shadow-sm transition hover:bg-blue-50 disabled:cursor-wait disabled:opacity-60 ${className}`}
    >
      {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <PenLine className="h-3 w-3" />}
      AI
    </button>
  );
}

function Field({ label, value, onChange, type = "text", placeholder, required, rewritePath }: { label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string; required?: boolean; rewritePath?: string }) {
  return (
    <div className="block">
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-600">{label}</span>
        {rewritePath ? <RewriteFieldButton path={rewritePath} value={value} fieldLabel={label} /> : null}
      </div>
      <input aria-label={label} required={required} type={type} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
    </div>
  );
}

function Area({ label, value, onChange, rows = 3, rewritePath }: { label: string; value: string; onChange: (value: string) => void; rows?: number; rewritePath?: string }) {
  return (
    <div className="block">
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-600">{label}</span>
        {rewritePath ? <RewriteFieldButton path={rewritePath} value={value} fieldLabel={label} /> : null}
      </div>
      <textarea aria-label={label} rows={rows} value={value || ""} onChange={(event) => onChange(event.target.value)} className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm leading-6 outline-none focus:border-[#0A4FE8]" />
    </div>
  );
}

type PointItem = { title: string; detail: string; value?: string };
function Points({ label, items, onChange, max, withValue, rewriteBase }: { label: string; items: PointItem[]; onChange: (items: PointItem[]) => void; max: number; withValue?: boolean; rewriteBase?: string }) {
  const update = (index: number, patch: Partial<PointItem>) => onChange(items.map((item, position) => (position === index ? { ...item, ...patch } : item)));
  return (
    <div>
      <span className="mb-2 block text-xs font-semibold text-slate-600">{label}</span>
      <div className="space-y-3">
        {items.map((item, index) => (
          <div key={index} className="rounded-xl border border-slate-200 p-3">
            <div className="flex items-center gap-2">
              <input aria-label={`${label} ${index + 1} title`} value={item.title} onChange={(event) => update(index, { title: event.target.value })} placeholder="Title" className="h-10 w-full rounded-lg border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-[#0A4FE8]" />
              {rewriteBase ? <RewriteFieldButton path={`${rewriteBase}.${index}.title`} value={item.title} fieldLabel={`${label} ${index + 1} title`} /> : null}
              <button type="button" onClick={() => onChange(items.filter((_, position) => position !== index))} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
            </div>
            <div className="relative mt-2">
              <textarea aria-label={`${label} ${index + 1} detail`} rows={2} value={item.detail} onChange={(event) => update(index, { detail: event.target.value })} placeholder="Detail" className="w-full rounded-lg border border-slate-200 px-3 py-2 pr-14 text-sm outline-none focus:border-[#0A4FE8]" />
              {rewriteBase ? <RewriteFieldButton path={`${rewriteBase}.${index}.detail`} value={item.detail} fieldLabel={`${label} ${index + 1} detail`} className="absolute right-2 top-2" /> : null}
            </div>
            {withValue && (
              <div className="relative mt-2">
                <input aria-label={`${label} ${index + 1} outcome label`} value={item.value || ""} onChange={(event) => update(index, { value: event.target.value })} placeholder="Outcome label, for example: shorter sales cycle" className="h-10 w-full rounded-lg border border-slate-200 px-3 pr-14 text-sm outline-none focus:border-[#0A4FE8]" />
                {rewriteBase ? <RewriteFieldButton path={`${rewriteBase}.${index}.value`} value={item.value || ""} fieldLabel={`${label} ${index + 1} outcome label`} className="absolute right-2 top-2" /> : null}
              </div>
            )}
          </div>
        ))}
      </div>
      {items.length < max && (
        <button type="button" onClick={() => onChange([...items, { title: "", detail: "", ...(withValue ? { value: "" } : {}) }])} className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-600">
          <Plus className="h-3.5 w-3.5" /> Add
        </button>
      )}
    </div>
  );
}

/**
 * Several email addresses in one field: type and press Enter, comma or space
 * (or paste a list), and each becomes a removable chip.
 */
function EmailChips({ label, values, onChange, placeholder, hint, busy = false, labels = {} }: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  hint?: string;
  busy?: boolean;
  labels?: Record<string, string>;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const commit = (text: string) => {
    const parts = text.split(/[\s,;]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find((entry) => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(entry));
    if (bad) { setError(`"${bad}" is not an email address.`); return; }
    setError("");
    onChange(Array.from(new Set([...values, ...parts])));
    setDraft("");
  };
  return (
    <div>
      <span className="mb-1.5 flex items-center gap-2 text-xs text-slate-500">{label}{busy && <Loader2 className="h-3 w-3 animate-spin" />}</span>
      <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1.5 focus-within:border-[#0A4FE8]">
        {values.map((email) => (
          <span key={email} title={labels[email] || email} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-blue-50 py-1 pe-1 ps-2 text-xs font-medium text-[#07133B]">
            <span className="truncate">{email}</span>
            <button type="button" onClick={() => onChange(values.filter((entry) => entry !== email))} aria-label={`Remove ${email}`} className="grid h-5 w-5 place-items-center rounded-md text-slate-400 hover:bg-white hover:text-rose-600"><X className="h-3 w-3" /></button>
          </span>
        ))}
        <input
          type="email"
          value={draft}
          onChange={(event) => { setDraft(event.target.value); setError(""); }}
          onKeyDown={(event) => {
            if (["Enter", ",", " ", ";"].includes(event.key)) { event.preventDefault(); commit(draft); }
            if (event.key === "Backspace" && !draft && values.length) onChange(values.slice(0, -1));
          }}
          onBlur={() => commit(draft)}
          onPaste={(event) => { const text = event.clipboardData.getData("text"); if (/[\s,;]/.test(text.trim())) { event.preventDefault(); commit(text); } }}
          placeholder={values.length ? "" : placeholder}
          aria-label={label}
          data-bare-field
          className="h-8 min-w-[10rem] flex-1 border-0 bg-transparent px-1 text-sm shadow-none outline-none"
        />
      </div>
      {error ? <p className="mt-1 text-[11px] text-rose-600">{error}</p> : hint ? <p className="mt-1 text-[11px] text-slate-400">{hint}</p> : null}
    </div>
  );
}

type TimelineEntry = ProposalEvent & { count: number; first_at: string };

/** Back-to-back openings read as one line: "Opened 6 times, 23 Oct 01:11 to 09:12". */
function collapseViews(events: ProposalEvent[]): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const event of events) {
    const previous = out[out.length - 1];
    if (event.event_type === "viewed" && previous?.event_type === "viewed") {
      previous.count += 1;
      previous.first_at = event.created_at;
      continue;
    }
    out.push({ ...event, count: 1, first_at: event.created_at });
  }
  return out;
}

function sentenceCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
