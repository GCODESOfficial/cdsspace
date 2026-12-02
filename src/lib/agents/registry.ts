/**
 * Every agent there is.
 *
 * Adding one here is enough: it is seeded into the table on the next read, so
 * it appears on the super admin screen with its defaults, turned off, waiting
 * for somebody to decide.
 *
 * The order is the order of the pipeline, which is also the order the screen
 * shows them in, so the chain reads as a chain.
 */
import "server-only";

import { ensureAgentsSeeded } from "@/lib/agents/config";
import { addressAgent, sourcingAgent, verificationAgent } from "@/lib/agents/prospecting";
import { clientOnboardingAgent, closingReminderAgent, proposalWriterAgent } from "@/lib/agents/outreach";
import { dispatchAgent } from "@/lib/agents/dispatch";
import { researchAgent } from "@/lib/agents/research";
import { claimCheckAgent } from "@/lib/agents/claim-check";
import { brandCheckAgent } from "@/lib/agents/brand-check";
import type { AgentDefinition, AgentKey } from "@/lib/agents/types";

export const AGENTS: AgentDefinition[] = [
  sourcingAgent,
  researchAgent,
  verificationAgent,
  brandCheckAgent,
  addressAgent,
  claimCheckAgent,
  proposalWriterAgent,
  dispatchAgent,
  closingReminderAgent,
  clientOnboardingAgent,
];

export function agentByKey(key: string): AgentDefinition | null {
  return AGENTS.find((agent) => agent.key === key) || null;
}

/** Writes any agent missing from the table, leaving settled ones alone. */
export async function seedAgents() {
  await ensureAgentsSeeded(AGENTS.map((agent) => ({
    key: agent.key,
    label: agent.label,
    description: agent.description,
    defaults: agent.defaults,
  })));
}

export type { AgentDefinition, AgentKey };
