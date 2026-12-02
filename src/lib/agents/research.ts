/**
 * The agent that keeps research actually running.
 *
 * Research was never missing. The pass that studies a company, reads its
 * site, works out its stack, judges its design, finds its people and scores
 * the fit has been there all along, and a schedule has been calling it every
 * five minutes. It does nothing, because it only advances a run somebody
 * started, and runs expire after four hours.
 *
 * So the queue sat at 1,098,679 companies with nothing researched in a day,
 * while the schedule reported success every five minutes. That is the worst
 * shape a fault can take: everything green, nothing happening.
 *
 * This agent owns the run. It starts one when there is none, restarts it when
 * the four hours lapse, and spends its whole turn advancing it. Nobody has to
 * remember to press anything, which is the entire difference between a
 * pipeline and a thing that works when somebody is watching.
 */
import "server-only";

import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { activeResearchRun, advanceResearchRun, startResearchRun } from "@/lib/prospect-research-runner";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

/** How deep the queue is, and how fast it is actually moving. */
export async function researchQueueDepth() {
  return glashMaybeOne<{
    queued: number; jumped: number; running: number; last_hour: number; last_24h: number;
  }>(
    `select
       (select count(*)::int from public.prospect_companies where enrichment_status = 'queued') as queued,
       (select count(*)::int from public.prospect_companies
         where enrichment_status = 'queued' and retry_requested_at is not null) as jumped,
       (select count(*)::int from public.prospect_companies where enrichment_status = 'running') as running,
       (select count(*)::int from public.prospect_companies where enriched_at > now() - interval '1 hour') as last_hour,
       (select count(*)::int from public.prospect_companies where enriched_at > now() - interval '24 hours') as last_24h`,
  );
}

async function runResearch(context: AgentContext): Promise<AgentResult> {
  const actions: AgentAction[] = [];
  const before = await researchQueueDepth();

  // Keep a run alive. Starting one when it already exists returns the
  // existing one, so this is safe to call every time.
  let run = await activeResearchRun();
  const started = !run;
  if (!run) {
    run = await startResearchRun({ actorKey: `agent:${context.config.key}`, actorName: "Prospect research agent" });
    if (run) {
      actions.push({
        subjectType: "admin",
        subjectId: run.id,
        action: "research_run_started",
        outcome: "done",
        detail: { reason: "no run was active, so nothing was being researched" },
      });
    }
  }

  if (!run) {
    return {
      examined: 0,
      actions,
      summary: "A research run could not be started.",
      detail: { queue: before },
    };
  }

  // Spend the whole turn advancing. The pass reads real websites and asks a
  // model about them, so a company takes seconds rather than milliseconds:
  // the way to research more is to keep going for longer, not to ask for
  // bigger batches, which only makes one sweep slower.
  const batchesPerSweep = Math.max(1, Math.min(Number(context.config.settings.batches_per_sweep ?? 4) || 4, 10));
  let processed = 0;
  let sweeps = 0;

  while (!context.outOfTime() && processed < context.budget) {
    const result = await advanceResearchRun({ batches: batchesPerSweep, budgetMs: 25_000 });
    sweeps += 1;
    if (!result.ran) break;
    const done = Number((result as { processed?: number }).processed || 0);
    processed += done;
    // Nothing left to claim: every remaining company is already being worked
    // on, or the queue is empty. Either way, stop rather than spin.
    if (done === 0) break;
  }

  const after = await researchQueueDepth();
  if (processed > 0) {
    actions.push({
      subjectType: "admin",
      subjectId: run.id,
      action: "researched",
      outcome: "done",
      detail: { companies: processed, sweeps, queue_before: before?.queued, queue_after: after?.queued },
    });
  }

  const perHour = after?.last_hour ?? 0;
  return {
    examined: processed,
    actions,
    summary: processed
      ? `Researched ${processed} ${processed === 1 ? "company" : "companies"} in ${sweeps} ${sweeps === 1 ? "sweep" : "sweeps"}. ${perHour} finished in the last hour, ${(after?.queued ?? 0).toLocaleString()} still queued.`
      : started
        ? "Started a research run. Nothing had been researching at all."
        : `Nothing was claimed this turn. ${(after?.queued ?? 0).toLocaleString()} are queued and ${after?.running ?? 0} are being worked on.`,
    detail: { queue: after, run_id: run.id, sweeps },
  };
}

export const researchAgent: AgentDefinition = {
  key: "prospect_research",
  label: "Prospect research",
  description: "Keeps a research run alive and advances it continuously, so queued companies are studied in full rather than waiting for somebody to press start.",
  handsOverFrom: "prospect_sourcing",
  handsOverTo: "prospect_verification",
  reachesOutside: false,
  defaults: {
    // The shortest the scheduler allows. Research is the one step where more
    // time spent is more work done, so it runs as often as it is permitted.
    scheduleMinutes: 5,
    // Companies per turn, not per batch. The real limit is the clock.
    perRunLimit: 200,
    dailyLimit: 5000,
    autonomy: "act",
    instructions: "Favour companies that already have a website, and the markets we are selling into.",
    settings: {
      batches_per_sweep: 4,
      // Four minutes, which is most of a five minute gap and well inside what
      // the route allows. A batch of four companies measures about two
      // minutes, so this is the difference between four companies a turn and
      // eight.
      run_budget_seconds: 240,
    },
  },
  run: runResearch,
};
