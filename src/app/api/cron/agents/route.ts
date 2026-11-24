import { NextRequest, NextResponse } from "next/server";

import { cronRequestAllowed } from "@/lib/security/cron-auth";
import { AGENTS, seedAgents } from "@/lib/agents/registry";
import { listAgentConfigs } from "@/lib/agents/config";
import { runAgent } from "@/lib/agents/runner";

/**
 * The heartbeat the agents run on.
 *
 * Fires often and does little. Each agent carries its own interval and decides
 * for itself whether it is due, so changing how often something happens is a
 * number on a screen rather than a change to a schedule file.
 *
 * Agents run one after another rather than together. They touch the same
 * tables and several of them call the same rate-limited services, and a slow
 * agent delaying a fast one by a few seconds costs nothing here.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!cronRequestAllowed(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  await seedAgents();
  const configs = await listAgentConfigs();
  const enabled = new Set(configs.filter((config) => config.enabled).map((config) => config.key));

  // Nothing is on. Say so plainly rather than reporting a successful sweep
  // that did nothing, which is how a switched-off pipeline goes unnoticed.
  if (!enabled.size) {
    return NextResponse.json({ ok: true, idle: true, reason: "No agent is turned on.", results: [] });
  }

  const only = req.nextUrl.searchParams.get("agent");
  const results = [];
  for (const definition of AGENTS) {
    if (only && definition.key !== only) continue;
    if (!enabled.has(definition.key)) continue;
    results.push(await runAgent(definition, { trigger: "schedule" }));
  }

  return NextResponse.json({ ok: true, ran: results.filter((result) => result.ran).length, results });
}
