"use client";

/**
 * The agents, and the controls for them.
 *
 * Built around the two questions somebody actually has: is this thing on, and
 * what has it been doing. Everything else is secondary, including the
 * settings, which is why the run history sits on the same screen rather than
 * behind a tab.
 *
 * The chain is drawn as a chain, because the handover is the part that is
 * hard to hold in your head: each agent says which step feeds it and which
 * step it feeds, so a gap in the middle is visible rather than inferred.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity, AlertTriangle, ArrowDown, CheckCircle2, Clock3, Loader2, Pause, Play, Save, Send, SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";

type Config = {
  key: string;
  enabled: boolean;
  autonomy: "draft" | "act";
  schedule_minutes: number;
  per_run_limit: number;
  daily_limit: number;
  instructions: string;
  settings: Record<string, unknown>;
  last_run_at: string | null;
  last_status: string | null;
  last_summary: string | null;
};

type Agent = {
  key: string;
  label: string;
  description: string;
  hands_over_from: string | null;
  hands_over_to: string | null;
  reaches_outside: boolean;
  config: Config | null;
};

type Run = {
  id: string;
  agent_key: string;
  started_at: string;
  status: string;
  examined: number;
  acted: number;
  summary: string;
  error: string | null;
  trigger: string;
};

const field = "h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-[#07133B] outline-none focus:border-[#0A4FE8]";
const labelText = "mb-1.5 block text-xs font-semibold text-slate-600";

function relative(value: string | null): string {
  if (!value) return "never";
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function everyText(minutes: number): string {
  if (minutes < 60) return `every ${minutes} minutes`;
  if (minutes < 1440) return `every ${Math.round(minutes / 60)} hours`;
  return `every ${Math.round(minutes / 1440)} days`;
}

export default function AdminAgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Partial<Config>>>({});
  const [open, setOpen] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/agents", { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "The agents could not be loaded.");
      setAgents(json.agents || []);
      setRuns(json.runs || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The agents could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const valueFor = (agent: Agent, key: keyof Config) => {
    const draft = drafts[agent.key];
    if (draft && key in draft) return draft[key];
    return agent.config?.[key];
  };

  const edit = (key: string, patch: Partial<Config>) =>
    setDrafts((current) => ({ ...current, [key]: { ...current[key], ...patch } }));

  const save = async (agent: Agent, patch?: Partial<Config>) => {
    const body = { key: agent.key, action: "save", ...(drafts[agent.key] || {}), ...(patch || {}) };
    setBusy(agent.key);
    try {
      const response = await fetch("/api/admin/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "That could not be saved.");
      setDrafts((current) => { const next = { ...current }; delete next[agent.key]; return next; });
      await load();
      toast.success(`${agent.label} saved.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That could not be saved.");
    } finally {
      setBusy("");
    }
  };

  const runNow = async (agent: Agent) => {
    setBusy(agent.key);
    try {
      const response = await fetch("/api/admin/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: agent.key, action: "run_now" }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "It could not be run.");
      const result = json.result;
      toast.success(result?.ran ? result.summary || "Finished." : result?.reason || "It did not run.");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "It could not be run.");
    } finally {
      setBusy("");
    }
  };

  const liveCount = useMemo(() => agents.filter((agent) => agent.config?.enabled).length, [agents]);

  if (loading) {
    return <main className="grid min-h-[60vh] place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></main>;
  }

  return (
    <main className="mx-auto max-w-[1100px] p-4 sm:p-7">
      <header className="mb-6">
        <p className="text-sm font-semibold text-[#0A4FE8]">Super admin</p>
        <h1 className="mt-1 text-2xl font-bold text-[#07133B] sm:text-3xl">Agents</h1>
        <p className="mt-2 text-sm text-slate-500">
          Seven agents, each owning one step. They hand over by leaving a record in the state the next one looks for, so
          the work carries on whether or not anyone is at a desk.
        </p>
      </header>

      <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <Activity className="h-4 w-4 shrink-0 text-[#0A4FE8]" />
        <p className="text-sm text-slate-600">
          <strong className="font-semibold text-[#07133B]">{liveCount} of {agents.length}</strong> turned on.
        </p>
        {liveCount === 0 && (
          <p className="text-xs text-amber-800">
            Everything is off. Nothing runs, and nothing is sent, until you turn an agent on here.
          </p>
        )}
      </div>

      <div className="space-y-3">
        {agents.map((agent, index) => {
          const config = agent.config;
          const enabled = Boolean(valueFor(agent, "enabled"));
          const autonomy = String(valueFor(agent, "autonomy") || "draft");
          const dirty = Boolean(drafts[agent.key]);
          const expanded = open === agent.key;
          const agentRuns = runs.filter((run) => run.agent_key === agent.key).slice(0, 5);

          return (
            <div key={agent.key}>
              {index > 0 && (
                <div className="flex justify-center py-1">
                  <ArrowDown className={`h-4 w-4 ${agent.hands_over_from ? "text-slate-300" : "text-transparent"}`} />
                </div>
              )}
              <section className={`rounded-2xl border bg-white p-4 shadow-sm sm:p-5 ${enabled ? "border-[#0A4FE8]/40" : "border-slate-200"}`}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-semibold text-[#07133B] break-words">{agent.label}</h2>
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        enabled ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-slate-200 bg-slate-50 text-slate-500"
                      }`}>
                        {enabled ? "On" : "Off"}
                      </span>
                      {agent.reaches_outside && (
                        <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                          autonomy === "act" ? "border-amber-300 bg-amber-50 text-amber-800" : "border-slate-200 bg-slate-50 text-slate-600"
                        }`}>
                          {autonomy === "act" ? "Sends for real" : "Prepares only"}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-slate-500 break-words">{agent.description}</p>
                    <p className="mt-1.5 text-xs text-slate-400">
                      {config ? everyText(Number(valueFor(agent, "schedule_minutes") || config.schedule_minutes)) : ""}
                      {config && ` · up to ${valueFor(agent, "per_run_limit")} a run, ${valueFor(agent, "daily_limit")} a day`}
                      {config?.last_run_at && ` · last ran ${relative(config.last_run_at)}`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                    <button
                      type="button"
                      onClick={() => save(agent, { enabled: !enabled })}
                      disabled={busy === agent.key}
                      className={`inline-flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold disabled:opacity-50 ${
                        enabled ? "border border-slate-200 text-slate-600" : "bg-[#0A4FE8] text-white hover:bg-[#0846cf]"
                      }`}
                    >
                      {enabled ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                      {enabled ? "Turn off" : "Turn on"}
                    </button>
                    <button
                      type="button"
                      onClick={() => runNow(agent)}
                      disabled={busy === agent.key || !enabled}
                      title={enabled ? "Run it now without waiting for the schedule" : "Turn it on first"}
                      className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
                    >
                      {busy === agent.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      Run now
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpen(expanded ? "" : agent.key)}
                      className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                    >
                      <SlidersHorizontal className="h-4 w-4" /> {expanded ? "Close" : "Adjust"}
                    </button>
                  </div>
                </div>

                {config?.last_summary && (
                  <p className="mt-3 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                    {config.last_status === "error"
                      ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                      : <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />}
                    {config.last_summary}
                  </p>
                )}

                {expanded && config && (
                  <div className="mt-5 border-t border-slate-200 pt-5">
                    <div className="grid gap-4 sm:grid-cols-3">
                      <label className="block">
                        <span className={labelText}>Run every (minutes)</span>
                        <input
                          type="number" min={5} max={10080}
                          value={Number(valueFor(agent, "schedule_minutes"))}
                          onChange={(event) => edit(agent.key, { schedule_minutes: Number(event.target.value) })}
                          className={field}
                        />
                      </label>
                      <label className="block">
                        <span className={labelText}>Most per run</span>
                        <input
                          type="number" min={1} max={500}
                          value={Number(valueFor(agent, "per_run_limit"))}
                          onChange={(event) => edit(agent.key, { per_run_limit: Number(event.target.value) })}
                          className={field}
                        />
                      </label>
                      <label className="block">
                        <span className={labelText}>Most per day</span>
                        <input
                          type="number" min={1} max={5000}
                          value={Number(valueFor(agent, "daily_limit"))}
                          onChange={(event) => edit(agent.key, { daily_limit: Number(event.target.value) })}
                          className={field}
                        />
                      </label>
                    </div>

                    {agent.reaches_outside && (
                      <label className="mt-4 block">
                        <span className={labelText}>What it is allowed to do</span>
                        <select
                          value={autonomy}
                          onChange={(event) => edit(agent.key, { autonomy: event.target.value as "draft" | "act" })}
                          className={field}
                        >
                          <option value="draft">Prepare the work and stop, for someone to send</option>
                          <option value="act">Send it</option>
                        </select>
                        <span className="mt-1.5 block text-xs text-slate-500">
                          {autonomy === "act"
                            ? "It sends on its own, with nobody checking first. It still cannot exceed the caps above."
                            : "It prepares everything and stops. Nothing reaches anyone outside until you change this."}
                        </span>
                      </label>
                    )}

                    <label className="mt-4 block">
                      <span className={labelText}>Your instructions to it</span>
                      <textarea
                        rows={3}
                        value={String(valueFor(agent, "instructions") ?? "")}
                        onChange={(event) => edit(agent.key, { instructions: event.target.value })}
                        placeholder="Tell it what to emphasise, what to avoid, and anything it keeps getting wrong."
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm leading-6 outline-none focus:border-[#0A4FE8]"
                      />
                      <span className="mt-1.5 block text-xs text-slate-500">
                        Carried into the writing this agent does. Correct it here rather than asking for a deploy.
                      </span>
                    </label>

                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => save(agent)}
                        disabled={busy === agent.key || !dirty}
                        className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#0846cf] disabled:opacity-50"
                      >
                        {busy === agent.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                        Save changes
                      </button>
                      {dirty && <span className="text-xs text-amber-700">Unsaved changes.</span>}
                    </div>

                    <div className="mt-5 border-t border-slate-200 pt-4">
                      <p className="mb-2 text-xs font-semibold text-slate-600">Recent runs</p>
                      {agentRuns.length === 0 ? (
                        <p className="text-xs text-slate-400">It has not run yet.</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {agentRuns.map((run) => (
                            <li key={run.id} className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-slate-600">
                              <Clock3 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                              <span className="text-slate-500">{relative(run.started_at)}</span>
                              <span className={`rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${
                                run.status === "error"
                                  ? "border-rose-200 bg-rose-50 text-rose-700"
                                  : run.status === "skipped"
                                    ? "border-slate-200 bg-slate-50 text-slate-500"
                                    : "border-emerald-200 bg-emerald-50 text-emerald-700"
                              }`}>{run.status}</span>
                              <span className="min-w-0 break-words">{run.error || run.summary || `looked at ${run.examined}, acted on ${run.acted}`}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          );
        })}
      </div>
    </main>
  );
}
