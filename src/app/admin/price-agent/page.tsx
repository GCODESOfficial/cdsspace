"use client";

/**
 * The Price Agent.
 *
 * A salesperson on a call has one question and no time: what does this cost.
 * The prices already existed, spread across the price list, the published
 * pricelists, merch, banners, plans and letterheads, which in practice meant
 * people guessed. A guess on a price is the one mistake that costs money
 * whichever way it lands.
 *
 * So the screen is a conversation, fixed to the viewport and scrolling only
 * where it has to, and every answer names the record it came from. When no
 * record exists the agent says so and offers to ask somebody who can set one,
 * rather than producing a number nobody can stand behind.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  BadgeCheck, Calculator, Check, Loader2, Plus, Ruler, Send, Trash2, X,
} from "lucide-react";
import { toast } from "sonner";
import { appConfirm } from "@/lib/app-notify";

type Match = { source: string; sourceHref: string; label: string; amounts: Record<string, number>; unit?: string | null };
type Message = { id: string; role: "user" | "agent"; body: string; sources: Array<{ source: string; href: string; label: string }>; created_at: string; pending?: boolean };
type Rate = {
  id: string; name: string; material: string | null; unit: string; price_ngn: string | number;
  minimum_charge_ngn: string | number | null; finishing_note: string | null;
  lead_time_days: number | null; notes: string | null; active: boolean; sort_order: number;
  created_by?: string | null; updated_by?: string | null; updated_at?: string | null;
  kind?: "print" | "service"; deliverables?: string | null;
};
type PriceRequest = {
  id: string; item_label: string; question: string; status: string; asked_by_name: string | null;
  context_note: string | null; answer_price_ngn: string | null; answer_note: string | null;
  answered_by: string | null; created_at: string;
};

const UNITS = [
  { value: "sq_ft", label: "per square foot" },
  { value: "sq_m", label: "per square metre" },
  { value: "linear_ft", label: "per linear foot" },
  { value: "linear_m", label: "per linear metre" },
  { value: "item", label: "each" },
];

const EXAMPLES = [
  "What's the price of a T-shirt?",
  "Flex banner 10ft by 4ft",
  "Roll-up banner",
  "Sticker printing 2ft x 3ft x50",
  "Logo identity",
];

const naira = (value: number) => `NGN ${Math.round(value).toLocaleString("en-NG")}`;

export default function PriceAgentPage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [rates, setRates] = useState<Rate[]>([]);
  const [requests, setRequests] = useState<PriceRequest[]>([]);
  const [openRequests, setOpenRequests] = useState(0);
  const [canManage, setCanManage] = useState(false);
  const [input, setInput] = useState("");
  const [asking, setAsking] = useState(false);
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState<"rates" | "requests">("rates");
  const [missing, setMissing] = useState<{ label: string; question: string } | null>(null);
  /**
   * The last thing asked, kept whether or not it was answered.
   *
   * An answer can be close and still wrong: asking for a brochure and being
   * shown a banner is the case that matters, because the number looks right
   * and gets read out. So asking for a proper price stays available after
   * every reply, not only after a blank one.
   */
  const [lastAsked, setLastAsked] = useState("");
  const [editing, setEditing] = useState<Partial<Rate> | null>(null);
  const [savingRate, setSavingRate] = useState(false);

  const thread = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/price-agent", { cache: "no-store", credentials: "include" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "Could not open the Price Agent.");
      setMessages(json.messages || []);
      setRates(json.rates || []);
      setOpenRequests(Number(json.open_requests || 0));
      setCanManage(Boolean(json.can_manage));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open the Price Agent.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const loadRequests = useCallback(async () => {
    const response = await fetch("/api/admin/price-agent?resource=requests", { cache: "no-store", credentials: "include" });
    const json = await response.json().catch(() => ({}));
    if (response.ok && json.ok) setRequests(json.requests || []);
  }, []);

  useEffect(() => { if (panel === "requests") void loadRequests(); }, [panel, loadRequests]);

  // The newest answer is the one being read out, so it stays in view.
  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || asking) return;
    setAsking(true);
    setMissing(null);
    setInput("");
    const now = new Date().toISOString();
    setMessages((current) => [
      ...current,
      { id: `local-${now}`, role: "user", body: text, sources: [], created_at: now },
      { id: `thinking-${now}`, role: "agent", body: "Checking every price on file...", sources: [], created_at: now, pending: true },
    ]);
    try {
      const response = await fetch("/api/admin/price-agent", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ask", question: text }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The Price Agent could not answer that.");
      setMessages((current) => [
        ...current.filter((message) => !message.pending),
        {
          id: `agent-${Date.now()}`, role: "agent", body: json.reply, created_at: new Date().toISOString(),
          sources: (json.matches || []).map((match: Match) => ({ source: match.source, href: match.sourceHref, label: match.label })),
        },
      ]);
      setLastAsked(text);
      if (json.missing_label) setMissing({ label: json.missing_label, question: text });
    } catch (error) {
      setMessages((current) => current.filter((message) => !message.pending));
      toast.error(error instanceof Error ? error.message : "The Price Agent could not answer that.");
    } finally {
      setAsking(false);
      box.current?.focus();
    }
  }

  async function requestPrice(label?: string, question?: string) {
    const item = (label ?? missing?.label ?? lastAsked).trim();
    const asked = (question ?? missing?.question ?? lastAsked).trim();
    if (!item) return;
    const response = await fetch("/api/admin/price-agent", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "request_price", item_label: item, question: asked }),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.ok) { toast.error(json.error || "The request could not be sent."); return; }
    toast.success(json.already_open
      ? "Somebody has already asked for this price. It is with them now."
      : "Asked. Whoever sets prices has been told, and it is on the requests list.");
    setMissing(null);
    setOpenRequests((count) => count + (json.already_open ? 0 : 1));
  }

  async function saveRate() {
    if (!editing) return;
    setSavingRate(true);
    try {
      const response = await fetch("/api/admin/price-agent", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_rate", ...editing }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The rate could not be saved.");
      toast.success("Rate saved. The agent quotes it from now on.");
      setEditing(null);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The rate could not be saved.");
    } finally {
      setSavingRate(false);
    }
  }

  async function removeRate(rate: Rate) {
    const sure = await appConfirm({
      title: "Remove this rate",
      message: `${rate.name} will stop being quoted. Nothing already quoted changes.`,
      confirmLabel: "Remove",
    });
    if (!sure) return;
    await fetch("/api/admin/price-agent", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_rate", id: rate.id }),
    });
    await load();
  }

  async function answerRequest(request: PriceRequest, outcome: "answered" | "declined", price: string, note: string) {
    const response = await fetch("/api/admin/price-agent", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "answer_request", id: request.id, outcome, answer_price_ngn: Number(price), note }),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.ok) { toast.error(json.error || "That could not be saved."); return; }
    toast.success(outcome === "answered" ? "Price recorded." : "Declined, with your reason.");
    await Promise.all([loadRequests(), load()]);
  }

  const activeRates = useMemo(() => rates.filter((rate) => rate.active), [rates]);

  return (
    // Fixed to the viewport: this is opened mid-call and scrolled within, not
    // a page somebody reads down.
    // The shell puts a 64px header above this on a phone and none on a wide
    // screen, so the height follows that rather than guessing at a variable.
    <main className="flex h-[calc(100dvh-64px)] min-h-0 flex-col bg-[#F5F8FF] lg:h-[100dvh]">
      <header className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[#0A4FE8]">Sales</p>
        <h1 className="mt-0.5 text-xl font-bold text-[#07133B]">Price Agent</h1>
        <p className="mt-0.5 text-[12.5px] text-slate-500">
          Ask what we charge for anything. Answers come from the Price List, the published pricelists, Merch and Banner Commerce, plan pricing and the rate cards, and every answer names where it came from.
        </p>
      </header>

      <div className="grid min-h-0 flex-1 gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
        {/* The conversation */}
        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div ref={thread} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {loading ? (
              <p className="py-16 text-center text-sm text-slate-400"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Opening</p>
            ) : messages.length === 0 ? (
              <div className="py-10 text-center">
                <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-blue-50 text-[#0A4FE8]"><Calculator className="h-6 w-6" /></span>
                <p className="mt-3 text-sm font-semibold text-[#07133B]">Ask what something costs</p>
                <p className="mx-auto mt-1 max-w-md text-[12.5px] text-slate-500">
                  Type it the way you would say it on a call. Give a size for anything printed by area and the total is worked out for you.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {EXAMPLES.map((example) => (
                    <button key={example} type="button" onClick={() => void ask(example)}
                      className="rounded-xl border border-slate-200 px-3 py-1.5 text-[12px] font-semibold text-slate-600 transition hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                      {example}
                    </button>
                  ))}
                </div>
              </div>
            ) : messages.map((message) => (
              <div key={message.id} className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-6 ${
                  message.role === "user" ? "bg-[#0A4FE8] text-white" : "border border-slate-200 bg-slate-50 text-[#07133B]"
                }`}>
                  <p className="whitespace-pre-wrap">{message.body}</p>
                  {message.role === "agent" && message.sources?.length > 0 && (
                    <p className="mt-2 flex flex-wrap gap-1.5 border-t border-slate-200 pt-2">
                      {Array.from(new Map(message.sources.map((source) => [source.source, source])).values()).map((source) => (
                        <Link key={source.source} href={source.href}
                          className="rounded-full bg-white px-2 py-0.5 text-[10.5px] font-semibold text-[#0A4FE8] ring-1 ring-slate-200 hover:ring-[#0A4FE8]">
                          {source.source}
                        </Link>
                      ))}
                    </p>
                  )}
                </div>
              </div>
            ))}

            {missing && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
                <p className="text-[12.5px] font-semibold text-amber-900">No price on file for &ldquo;{missing.label}&rdquo;</p>
                <p className="mt-0.5 text-[12px] text-amber-800">
                  Rather than quote a guess, ask whoever sets prices. They are told straight away and it is recorded here until it is answered.
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void requestPrice()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3 text-[12px] font-semibold text-white">
                    <BadgeCheck className="h-3.5 w-3.5" /> Ask for this price
                  </button>
                  <button type="button" onClick={() => setMissing(null)}
                    className="inline-flex h-9 items-center rounded-xl border border-amber-300 px-3 text-[12px] font-semibold text-amber-800">
                    Not now
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-slate-100 bg-white p-3">
            <div className="flex items-end gap-2">
              <textarea
                ref={box}
                value={input}
                rows={1}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void ask(input); }
                }}
                placeholder="What's the price of a T-shirt? Flex banner 10ft by 4ft?"
                className="min-h-11 flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2.5 text-[13px] outline-none focus:border-[#0A4FE8]"
              />
              <button type="button" onClick={() => void ask(input)} disabled={!input.trim() || asking}
                className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-[13px] font-semibold text-white disabled:opacity-50">
                {asking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Ask
              </button>
            </div>
            {lastAsked && !missing && (
              <p className="mt-2 text-[11.5px] text-slate-500">
                Not the right thing? That answer is the closest match on file, not a quote for something we have never priced.{" "}
                <button type="button" onClick={() => void requestPrice(lastAsked, lastAsked)}
                  className="font-semibold text-[#0A4FE8] underline">
                  Ask for proper pricing
                </button>
              </p>
            )}
          </div>
        </section>

        {/* Rates and requests */}
        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="flex shrink-0 items-center gap-1 border-b border-slate-100 p-2">
            {([["rates", "Rate cards"], ["requests", `Price requests${openRequests ? ` (${openRequests})` : ""}`]] as const).map(([value, label]) => (
              <button key={value} type="button" onClick={() => setPanel(value)}
                className={`inline-flex h-9 flex-1 items-center justify-center rounded-xl px-3 text-[12.5px] font-semibold ${
                  panel === value ? "bg-[#0A4FE8] text-white" : "text-slate-500 hover:bg-slate-50"
                }`}>
                {label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {panel === "rates" ? (
              <>
                <p className="mb-2 flex items-start gap-1.5 text-[11.5px] leading-snug text-slate-500">
                  <Ruler className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                  What we charge by area: flex, flag material, stickers and the like. Give the agent a size and it works out the total, minimum charge included.
                </p>
                {canManage && (
                  <button type="button" onClick={() => setEditing({ unit: "sq_ft", active: true, kind: "print" })}
                    className="mb-2 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 text-[12.5px] font-semibold text-slate-500 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                    <Plus className="h-3.5 w-3.5" /> Add a rate
                  </button>
                )}
                <ul className="space-y-2">
                  {activeRates.map((rate) => (
                    <li key={rate.id} className="rounded-xl border border-slate-200 p-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-[#07133B]">
                            {rate.name}
                            <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold ${
                              rate.kind === "service" ? "bg-violet-50 text-violet-700" : "bg-slate-100 text-slate-600"
                            }`}>
                              {rate.kind === "service" ? "Service" : "Print"}
                            </span>
                          </p>
                          <p className="mt-0.5 text-[11.5px] text-slate-500">
                            {naira(Number(rate.price_ngn))} {UNITS.find((unit) => unit.value === rate.unit)?.label || rate.unit}
                            {rate.minimum_charge_ngn ? ` · minimum ${naira(Number(rate.minimum_charge_ngn))}` : ""}
                            {rate.lead_time_days !== null ? ` · ${rate.lead_time_days} working days` : ""}
                          </p>
                          {rate.material && <p className="mt-0.5 truncate text-[11px] text-slate-400">{rate.material}</p>}
                          {rate.deliverables && <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">{rate.deliverables}</p>}
                          {/* Who set this, so a disputed quote traces to a person. */}
                          {(rate.updated_by || rate.created_by) && (
                            <p className="mt-0.5 truncate text-[11px] text-slate-400">
                              Set by {rate.updated_by || rate.created_by}
                              {rate.updated_at ? ` · ${new Date(rate.updated_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : ""}
                            </p>
                          )}
                        </div>
                        {canManage && (
                          <span className="flex shrink-0 gap-1">
                            <button type="button" onClick={() => setEditing(rate)} aria-label={`Edit ${rate.name}`}
                              className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-blue-50 hover:text-[#0A4FE8]"><Calculator className="h-3.5 w-3.5" /></button>
                            <button type="button" onClick={() => void removeRate(rate)} aria-label={`Remove ${rate.name}`}
                              className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <RequestList requests={requests} canManage={canManage} onAnswer={answerRequest} />
            )}
          </div>
        </section>
      </div>

      {editing && (
        <RateEditor
          rate={editing}
          saving={savingRate}
          onChange={setEditing}
          onClose={() => setEditing(null)}
          onSave={() => void saveRate()}
        />
      )}
    </main>
  );
}

function RequestList({
  requests, canManage, onAnswer,
}: {
  requests: PriceRequest[];
  canManage: boolean;
  onAnswer: (request: PriceRequest, outcome: "answered" | "declined", price: string, note: string) => Promise<void>;
}) {
  const [drafts, setDrafts] = useState<Record<string, { price: string; note: string }>>({});
  if (!requests.length) return <p className="py-10 text-center text-[12.5px] text-slate-400">Nothing has been asked for yet.</p>;
  return (
    <ul className="space-y-2">
      {requests.map((request) => {
        const draft = drafts[request.id] || { price: "", note: "" };
        const open = request.status === "open";
        return (
          <li key={request.id} className="rounded-xl border border-slate-200 p-2.5">
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 text-[13px] font-semibold text-[#07133B]">{request.item_label}</p>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                open ? "bg-amber-50 text-amber-700" : request.status === "answered" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
              }`}>
                {open ? "Waiting" : request.status === "answered" ? "Answered" : "Declined"}
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] text-slate-500">Asked by {request.asked_by_name || "a colleague"} · &ldquo;{request.question}&rdquo;</p>
            {request.answer_price_ngn && (
              <p className="mt-1 text-[12px] font-semibold text-emerald-700">{naira(Number(request.answer_price_ngn))} · set by {request.answered_by}</p>
            )}
            {request.answer_note && <p className="mt-0.5 text-[11.5px] text-slate-500">{request.answer_note}</p>}
            {open && canManage && (
              <div className="mt-2 space-y-1.5">
                <input
                  value={draft.price}
                  onChange={(event) => setDrafts((current) => ({ ...current, [request.id]: { ...draft, price: event.target.value } }))}
                  inputMode="decimal"
                  placeholder="Price in naira"
                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-[12.5px] outline-none focus:border-[#0A4FE8]"
                />
                <input
                  value={draft.note}
                  onChange={(event) => setDrafts((current) => ({ ...current, [request.id]: { ...draft, note: event.target.value } }))}
                  placeholder="A note for whoever asked"
                  className="h-9 w-full rounded-lg border border-slate-200 px-2.5 text-[12.5px] outline-none focus:border-[#0A4FE8]"
                />
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => void onAnswer(request, "answered", draft.price, draft.note)}
                    className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#0A4FE8] text-[12px] font-semibold text-white">
                    <Check className="h-3.5 w-3.5" /> Set the price
                  </button>
                  <button type="button" onClick={() => void onAnswer(request, "declined", "", draft.note)}
                    className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 px-3 text-[12px] font-semibold text-slate-600">
                    Decline
                  </button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function RateEditor({
  rate, saving, onChange, onClose, onSave,
}: {
  rate: Partial<Rate>;
  saving: boolean;
  onChange: (next: Partial<Rate>) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const set = (patch: Partial<Rate>) => onChange({ ...rate, ...patch });
  return (
    <div className="layer-modal fixed inset-0 flex items-end justify-center bg-[#07133B]/60 p-3 backdrop-blur-sm sm:items-center">
      <div role="dialog" aria-modal="true" aria-label="A rate charged by area" className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <h2 className="text-[15px] font-semibold text-[#07133B]">{rate.id ? "Edit rate" : "Add a rate"}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="max-h-[70dvh] space-y-3 overflow-y-auto p-5">
          <Field label="What it is called">
            <input value={rate.name || ""} onChange={(event) => set({ name: event.target.value })}
              placeholder="Flex banner printing" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
          </Field>
          {/* Printed work and work done are priced the same way and described
              differently. Asking every rate for a material is how "Flex banner
              Design" ended up with a blank nobody could fill in. */}
          <Field label="What kind of rate">
            <div className="inline-flex w-full rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              {([["print", "Product or print"], ["service", "Service"]] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => set({ kind: value })}
                  aria-pressed={(rate.kind || "print") === value}
                  className={`h-9 flex-1 rounded-[10px] px-3 text-[12.5px] font-semibold transition ${
                    (rate.kind || "print") === value ? "bg-white text-[#0A4FE8] shadow-sm" : "text-slate-500"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
          {(rate.kind || "print") === "print" ? (
            <Field label="Material">
              <input value={rate.material || ""} onChange={(event) => set({ material: event.target.value })}
                placeholder="Flex (440gsm)" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
            </Field>
          ) : (
            <Field label="Deliverables" hint="What the client receives. One per line, or separated by commas.">
              <textarea value={rate.deliverables || ""} onChange={(event) => set({ deliverables: event.target.value })} rows={3}
                placeholder={"Print-ready artwork\nSource file\n2 revision rounds"}
                className="w-full rounded-xl border border-slate-200 p-3 text-sm leading-6 outline-none focus:border-[#0A4FE8]" />
            </Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Price in naira">
              <input value={String(rate.price_ngn ?? "")} onChange={(event) => set({ price_ngn: event.target.value })}
                inputMode="decimal" placeholder="1200" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
            </Field>
            <Field label="Charged">
              <select value={rate.unit || "sq_ft"} onChange={(event) => set({ unit: event.target.value })}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]">
                {UNITS.map((unit) => <option key={unit.value} value={unit.value}>{unit.label}</option>)}
              </select>
            </Field>
            <Field label="Minimum charge" hint={(rate.kind || "print") === "print" ? "Small jobs cost more than their area suggests." : "The least this service is quoted at."}>
              <input value={String(rate.minimum_charge_ngn ?? "")} onChange={(event) => set({ minimum_charge_ngn: event.target.value })}
                inputMode="decimal" placeholder="12000" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
            </Field>
            <Field label="Working days">
              <input value={String(rate.lead_time_days ?? "")} onChange={(event) => set({ lead_time_days: Number(event.target.value) })}
                inputMode="numeric" placeholder="2" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
            </Field>
          </div>
          <Field label="Notes" hint="What is included, and what is quoted separately.">
            <textarea value={rate.notes || ""} onChange={(event) => set({ notes: event.target.value })} rows={2}
              className="w-full rounded-xl border border-slate-200 p-3 text-sm leading-6 outline-none focus:border-[#0A4FE8]" />
          </Field>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
          <button type="button" onClick={onClose} className="inline-flex h-10 items-center rounded-xl border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-600">Cancel</button>
          <button type="button" onClick={onSave} disabled={saving}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-[12.5px] font-semibold text-white disabled:opacity-60">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save rate
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-400">{hint}</span>}
    </label>
  );
}
