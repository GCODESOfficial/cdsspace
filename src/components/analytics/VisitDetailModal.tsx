"use client";

/**
 * Every individual opening of one proposal or invoice.
 *
 * The row in the table summarises: opened twice, fifteen percent, from
 * Onitsha. Those are the right numbers for a list and the wrong ones for a
 * decision. Whether to pick up the phone depends on which of the two openings
 * was the long one, whether the second came from a different device in a
 * different city, and whether it was a person at all rather than a link
 * preview from their mail scanner.
 *
 * So each visit is shown on its own, in the order they happened, with what
 * was learned about it. Openings by machines are kept and labelled rather
 * than hidden, because "opened twice" meaning once by a person and once by
 * Outlook is the single most misleading number on the screen.
 */

import { useCallback, useEffect, useState } from "react";
import {
  Clock3, Globe2, Languages, Laptop, Link2, MapPin, Monitor, Network, Bot, User, X,
} from "lucide-react";

type Visit = {
  id: string;
  kind: string;
  viewed_at: string;
  last_seen_at: string;
  seconds_active: number;
  max_depth: number;
  device_type: string | null;
  os_name: string | null;
  browser_name: string | null;
  bot_name: string | null;
  visitor_label: string | null;
  visits_from_this_device: number;
  is_person: boolean;
  city: string | null;
  region: string | null;
  country: string | null;
  country_code: string | null;
  network: string | null;
  timezone: string | null;
  language: string | null;
  screen: string | null;
  referrer: string | null;
};

type Payload = {
  visits: Visit[];
  summary: {
    total: number; people: number; machines: number; devices: number;
    places: number; longest_seconds: number; deepest: number;
  };
  ip_note: string;
};

function duration(seconds: number): string {
  if (!seconds) return "opened and closed";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function when(value: string): string {
  const at = new Date(value);
  const minutes = Math.round((Date.now() - at.getTime()) / 60_000);
  const ago = minutes < 1 ? "just now"
    : minutes < 60 ? `${minutes}m ago`
      : minutes < 1440 ? `${Math.round(minutes / 60)}h ago`
        : `${Math.round(minutes / 1440)}d ago`;
  return `${at.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${ago}`;
}

function Fact({ icon: Icon, label, value }: { icon: typeof MapPin; label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-slate-600" title={label}>
      <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      {value}
    </span>
  );
}

export function VisitDetailModal({ id, kind, title, onClose }: {
  id: string;
  kind: "proposal" | "invoice";
  title: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [showMachines, setShowMachines] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/admin/analytics/visits?kind=${kind}&id=${id}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "These openings could not be loaded.");
      setData(json);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "These openings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [id, kind]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const people = (data?.visits || []).filter((visit) => visit.is_person);
  const machines = (data?.visits || []).filter((visit) => !visit.is_person);
  const shown = showMachines ? data?.visits || [] : people;

  return (
    <div
      className="layer-modal-top fixed inset-0 flex items-end justify-center bg-[#07133B]/60 p-3 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label="Who opened this" className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-[0_28px_80px_rgba(7,19,59,0.28)]">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#0A4FE8]">Who opened this</p>
            <h2 className="mt-0.5 truncate text-lg font-bold text-[#07133B]">{title}</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading ? (
            <p className="py-10 text-center text-sm text-slate-400">Loading</p>
          ) : error ? (
            <p className="text-sm text-rose-600">{error}</p>
          ) : !data || !data.visits.length ? (
            <p className="py-10 text-center text-sm text-slate-400">Nobody has opened this yet.</p>
          ) : (
            <>
              <div className="mb-4 grid gap-3 sm:grid-cols-4">
                {[
                  { label: "Opened by people", value: String(data.summary.people) },
                  { label: "Devices", value: String(data.summary.devices) },
                  { label: "Longest read", value: duration(data.summary.longest_seconds) },
                  { label: "Furthest read", value: `${data.summary.deepest}%` },
                ].map((card) => (
                  <div key={card.label} className="rounded-xl border border-slate-200 p-3">
                    <p className="text-[11px] text-slate-500">{card.label}</p>
                    <p className="mt-0.5 text-lg font-semibold text-[#07133B]">{card.value}</p>
                  </div>
                ))}
              </div>

              <ul className="space-y-2.5">
                {shown.map((visit) => (
                  <li key={visit.id} className={`rounded-xl border p-3.5 ${visit.is_person ? "border-slate-200" : "border-slate-100 bg-slate-50"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2">
                        {visit.is_person
                          ? <User className="h-4 w-4 text-emerald-600" />
                          : <Bot className="h-4 w-4 text-slate-400" />}
                        <span className="text-sm font-semibold text-[#07133B]">
                          {visit.is_person ? "Opened by a person" : `${visit.bot_name} opened the link`}
                        </span>
                        {visit.kind !== "client" && (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] text-slate-500">{visit.kind}</span>
                        )}
                      </span>
                      <span className="text-[11.5px] text-slate-500">{when(visit.viewed_at)}</span>
                    </div>

                    {visit.is_person && (
                      <p className="mt-1.5 text-[12.5px] text-slate-600">
                        Read for <strong className="font-semibold text-[#07133B]">{duration(visit.seconds_active)}</strong>
                        {" and reached "}
                        <strong className="font-semibold text-[#07133B]">{visit.max_depth}%</strong> of it.
                        {visit.visits_from_this_device > 1 && (
                          <span className="text-slate-500"> This device has opened it {visit.visits_from_this_device} times.</span>
                        )}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                      <Fact icon={MapPin} label="Where" value={[visit.city, visit.region, visit.country].filter(Boolean).join(", ")} />
                      <Fact icon={Network} label="Network or provider" value={visit.network} />
                      <Fact icon={Laptop} label="Device" value={[visit.device_type, visit.os_name].filter(Boolean).join(" · ")} />
                      <Fact icon={Globe2} label="Browser" value={visit.browser_name} />
                      <Fact icon={Monitor} label="Screen" value={visit.screen} />
                      <Fact icon={Clock3} label="Their timezone" value={visit.timezone} />
                      <Fact icon={Languages} label="Language" value={visit.language} />
                      <Fact icon={User} label="Device" value={visit.visitor_label} />
                    </div>

                    {visit.referrer && (
                      <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11.5px] text-slate-500">
                        <Link2 className="h-3.5 w-3.5 text-slate-400" />
                        Came from {visit.referrer}
                      </p>
                    )}
                  </li>
                ))}
              </ul>

              {machines.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowMachines((open) => !open)}
                  className="mt-3 text-xs font-semibold text-[#0A4FE8]"
                >
                  {showMachines
                    ? "Hide the link previews and scanners"
                    : `Show ${machines.length} opening${machines.length === 1 ? "" : "s"} by link previews and mail scanners`}
                </button>
              )}

              {/* Said plainly rather than left for somebody to wonder why the
                  address is missing. */}
              <p className="mt-5 rounded-xl bg-slate-50 p-3 text-[11.5px] leading-5 text-slate-500">
                {data.ip_note}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
