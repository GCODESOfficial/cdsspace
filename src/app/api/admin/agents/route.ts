import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { AGENTS, agentByKey, seedAgents } from "@/lib/agents/registry";
import { listAgentConfigs, updateAgentConfig } from "@/lib/agents/config";
import { listAgentActions, listAgentRuns, runAgent } from "@/lib/agents/runner";

/**
 * The agents, from the super admin's side.
 *
 * Reading gives the whole picture at once: what each agent is, where it sits
 * in the chain, how it is configured, and what it has actually been doing.
 * An agent you cannot watch is one you have to trust blindly.
 *
 * Writing is restricted to super admins. These settings decide whether
 * something emails real companies and how many it may reach in a day, which
 * is not a permission to hand around.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "super_admin_only");
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  await seedAgents();
  const [configs, runs, actions] = await Promise.all([
    listAgentConfigs(),
    listAgentRuns({ limit: 40 }),
    listAgentActions({ limit: 60 }),
  ]);

  // The code is the source of truth for what an agent is and what it hands
  // over to; the table only holds what somebody chose.
  const shape = AGENTS.map((definition) => {
    const config = configs.find((entry) => entry.key === definition.key);
    return {
      key: definition.key,
      label: definition.label,
      description: definition.description,
      hands_over_from: definition.handsOverFrom,
      hands_over_to: definition.handsOverTo,
      reaches_outside: definition.reachesOutside,
      config: config || null,
    };
  });

  return NextResponse.json({ ok: true, agents: shape, runs, actions }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  }
  const { session, denied } = await requireAdmin(req, "super_admin_only");
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const key = String(body.key || "");
  const definition = agentByKey(key);
  if (!definition) return NextResponse.json({ ok: false, error: "Unknown agent." }, { status: 400 });

  const action = String(body.action || "save");

  if (action === "save") {
    const updated = await updateAgentConfig(key, body);
    if (!updated) return NextResponse.json({ ok: false, error: "This agent is not set up." }, { status: 404 });
    return NextResponse.json({ ok: true, config: updated });
  }

  if (action === "run_now") {
    // Starting early, not a licence to ignore the caps: the runner applies
    // the daily limit and the overlap guard either way.
    const result = await runAgent(definition, { force: true, trigger: `admin:${session.email}` });
    return NextResponse.json({ ok: true, result });
  }

  return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
}
