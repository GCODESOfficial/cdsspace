"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Clock, Globe, Lightbulb, Loader2, MapPin, Monitor, RefreshCw, Smartphone, Tablet } from "lucide-react";

/**
 * How a proposal has been read: every opening with its device, place and the
 * reader's own clock, how long they stayed and how far they got, rolled up
 * into a few figures and a suggested next step.
 */

type Visit = {
  id: string;
  kind: "client" | "internal" | "preview" | "scanner";
  viewed_at: string;
  last_seen_at: string;
  seconds_active: number;
  max_depth: number;
  device_type: string | null;
  os_name: string | null;
  browser_name: string | null;
  bot_name: string | null;
  visitor_key: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  network: string | null;
  timezone: string | null;
  language: string | null;
  screen: string | null;
  referrer: string | null;
};

function duration(seconds: number) {
  if (seconds < 5) return "a few seconds";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min${seconds % 60 >= 10 ? ` ${seconds % 60} s` : ""}`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function when(value: string) {
  return new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function theirTime(value: string, timezone: string | null) {
  if (!timezone) return "";
  try {
    return new Date(value).toLocaleString("en-GB", { timeZone: timezone, weekday: "short", hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s?([ap])m/i, (_, letter) => ` ${letter.toLowerCase()}m`);
  } catch {
    return "";
  }
}

function placeOf(visit: Visit) {
  const place = [visit.city, visit.region !== visit.city ? visit.region : null, visit.country].filter(Boolean).join(", ");
  if (place) return place;
  // No network lookup yet: the browser's own time zone still places them.
  return visit.timezone ? `${visit.timezone.split("/").pop()!.replace(/_/g, " ")} time zone` : "";
}

function ago(value: string) {
  const hours = (Date.now() - new Date(value).getTime()) / 3_600_000;
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min ago`;
  if (hours < 48) return `${Math.round(hours)} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** The step the reading pattern points to, in plain words. */
function insight(client: Visit[], previews: Visit[], scanners: Visit[], devices: number, places: number) {
  if (!client.length) {
    if (previews.length) return `Not opened by the client yet, but the link was pasted into ${Array.from(new Set(previews.map((visit) => visit.bot_name).filter(Boolean))).join(", ")}. Give it a day before following up.`;
    /**
     * A scan is the one piece of good news available when nobody has read it:
     * the message was accepted and the link was reachable, so a follow-up is
     * worth sending rather than assuming it bounced into a spam folder.
     */
    if (scanners.length) return `Their mail filter opened the link, so the email arrived and the proposal loads. Nobody has read it yet. Follow up with a short note rather than resending the same email.`;
    return "Not opened yet. If it has been two working days, resend it or follow up with a short note.";
  }
  const totalSeconds = client.reduce((sum, visit) => sum + visit.seconds_active, 0);
  const deepest = Math.max(...client.map((visit) => visit.max_depth));
  const last = client[0];
  const recent = Date.now() - new Date(last.viewed_at).getTime() < 24 * 3_600_000;
  const lines: string[] = [];
  if (devices >= 3 || places >= 2) lines.push(`Opened on ${devices} devices${places >= 2 ? ` in ${places} places` : ""}: it is likely being passed around their team. Ask who else should join the conversation.`);
  if (deepest >= 75 && totalSeconds >= 120) lines.push("Read through properly. A good moment to suggest a short call to shape the scope.");
  else if (totalSeconds < 45) lines.push("Only skimmed so far. A follow-up that leads with the single strongest point may land better than the full deck.");
  if (recent) lines.push(`Last opened ${ago(last.viewed_at)}: follow up while it is fresh.`);
  if (previews.length) lines.push(`The link was also shared on ${Array.from(new Set(previews.map((visit) => visit.bot_name).filter(Boolean))).join(", ")}.`);
  return lines.join(" ") || `Opened ${client.length} time${client.length === 1 ? "" : "s"}. Follow up with the next step from the proposal.`;
}

export function ProposalVisitsPanel({ proposalId, sends, lastSent }: { proposalId: string; sends: number; lastSent: string | null }) {
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const [error, setError] = useState("");
  const [showOthers, setShowOthers] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const response = await fetch(`/api/admin/deals?resource=proposal_visits&id=${encodeURIComponent(proposalId)}`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Visits could not be loaded.");
      setVisits(json.visits || []);
      setError("");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Visits could not be loaded.");
    } finally { setRefreshing(false); }
  }, [proposalId]);

  useEffect(() => { setVisits(null); void load(); }, [load]);

  const client = useMemo(() => (visits || []).filter((visit) => visit.kind === "client"), [visits]);
  const others = useMemo(() => (visits || []).filter((visit) => visit.kind !== "client"), [visits]);
  const previews = useMemo(() => others.filter((visit) => visit.kind === "preview"), [others]);
  const scanners = useMemo(() => others.filter((visit) => visit.kind === "scanner"), [others]);
  // Devices are numbered in the order they first appeared.
  const deviceNumber = useMemo(() => {
    const order = new Map<string, number>();
    [...client].reverse().forEach((visit) => { if (visit.visitor_key && !order.has(visit.visitor_key)) order.set(visit.visitor_key, order.size + 1); });
    return order;
  }, [client]);
  const places = new Set(client.map((visit) => visit.country && visit.city ? `${visit.city}|${visit.country}` : visit.timezone).filter(Boolean)).size;
  const totalSeconds = client.reduce((sum, visit) => sum + visit.seconds_active, 0);
  const deepest = client.length ? Math.max(...client.map((visit) => visit.max_depth)) : 0;

  if (!visits && !error) {
    return <div className="grid h-28 place-items-center rounded-2xl border border-slate-200"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>;
  }

  return (
    <div className="space-y-4">
      {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Figure label="Sends" value={String(sends)} hint={lastSent ? `Last ${when(lastSent)}` : "Not sent"} />
        <Figure label="Client opens" value={String(client.length)} hint={client[0] ? `Last ${ago(client[0].viewed_at)}` : "Not opened"} />
        <Figure label="Devices" value={String(deviceNumber.size)} hint={deviceNumber.size > 1 ? "Different devices" : deviceNumber.size ? "One device" : "-"} />
        <Figure label="Places" value={String(places)} hint={client[0] ? placeOf(client[0]) || "Locating" : "-"} />
        <Figure label="Reading time" value={client.length ? duration(totalSeconds) : "-"} hint="With the page in view" />
        <Figure label="Furthest read" value={client.length ? `${deepest}%` : "-"} hint="Of the proposal" />
        {/* Shown rather than hidden: a proposal reaching the inbox and being
            scanned is real news, and it is the figure most easily mistaken
            for the client opening it. */}
        <Figure label="Security scans" value={String(scanners.length)} hint={scanners.length ? "Opened by their mail filter, not a person" : "None"} />
      </div>

      <div className="flex items-start gap-3 rounded-2xl border border-blue-100 bg-blue-50/60 p-4">
        <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-[#0A4FE8]" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-[#07133B]">What this suggests</p>
          <p className="mt-0.5 text-sm text-slate-600">{insight(client, previews, scanners, deviceNumber.size, places)}</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={refreshing} aria-label="Refresh visits" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white hover:text-[#0A4FE8]">
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 p-4">
        <h3 className="text-sm font-semibold text-[#07133B]">Visits</h3>
        {client.length === 0 ? (
          <p className="mt-2 text-sm text-slate-400">No client visits recorded yet. Detailed tracking covers openings from now on; earlier openings are in the timeline below.</p>
        ) : (
          <ol className="mt-3 divide-y divide-slate-100">
            {client.map((visit) => <VisitRow key={visit.id} visit={visit} device={visit.visitor_key ? deviceNumber.get(visit.visitor_key) || null : null} />)}
          </ol>
        )}
        {others.length > 0 && (
          <div className="mt-3 border-t border-slate-100 pt-3">
            <button type="button" onClick={() => setShowOthers(!showOthers)} className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-[#0A4FE8]">
              {showOthers ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              Not counted: {[
                previews.length ? `${previews.length} link preview${previews.length === 1 ? "" : "s"}` : "",
                scanners.length ? `${scanners.length} security scan${scanners.length === 1 ? "" : "s"}` : "",
                others.length - previews.length - scanners.length ? `${others.length - previews.length - scanners.length} from our team` : "",
              ].filter(Boolean).join(", ")}
            </button>
            {showOthers && (
              <ol className="mt-2 divide-y divide-slate-100 opacity-75">
                {others.map((visit) => <VisitRow key={visit.id} visit={visit} device={null} />)}
              </ol>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 p-3.5">
      <span className="block text-xs font-medium text-slate-500">{label}</span>
      <span className="mt-1 block text-xl font-semibold text-[#07133B]">{value}</span>
      <span className="mt-0.5 block truncate text-[11px] text-slate-400" title={hint}>{hint}</span>
    </div>
  );
}

function VisitRow({ visit, device }: { visit: Visit; device: number | null }) {
  const Icon = visit.device_type === "phone" ? Smartphone : visit.device_type === "tablet" ? Tablet : Monitor;
  const deviceLabel = visit.kind === "preview"
    ? `Link preview by ${visit.bot_name || "a bot"}`
    : visit.kind === "scanner"
      // It presents itself as a browser, so naming the browser here would be
      // repeating the disguise back to the person reading this panel.
      ? `Security scan from ${visit.network || "a datacentre"}`
      : [visit.os_name, visit.browser_name].filter(Boolean).join(" · ") || "Unknown device";
  // A preview bot's address is the chat service's server, not the reader.
  const place = visit.kind === "preview" ? "" : placeOf(visit);
  // A scanner's clock and location are the datacentre's, not the client's.
  const local = visit.kind === "preview" || visit.kind === "scanner" ? "" : theirTime(visit.viewed_at, visit.timezone);
  return (
    <li className="flex gap-3 py-3 text-sm">
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600"><Icon className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-[#07133B]">
          {deviceLabel}
          {device && <span className="ms-2 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">Device {device}</span>}
          {visit.kind === "internal" && <span className="ms-2 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">Our team</span>}
        </p>
        <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{when(visit.viewed_at)}{local ? ` · ${local} their time` : ""}</span>
          {place && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" />{place}</span>}
          {visit.network && visit.kind !== "preview" && <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" />{visit.network}</span>}
        </p>
        {visit.kind !== "preview" && (
          <p className="mt-1 text-xs text-slate-500">
            {visit.seconds_active > 0 ? `Read for ${duration(visit.seconds_active)}` : "Opened briefly"}
            {visit.max_depth > 0 ? ` · reached ${visit.max_depth}% of the proposal` : ""}
            {visit.screen && visit.screen !== "0x0" ? ` · screen ${visit.screen}` : ""}
            {visit.language ? ` · ${visit.language}` : ""}
          </p>
        )}
      </div>
    </li>
  );
}
