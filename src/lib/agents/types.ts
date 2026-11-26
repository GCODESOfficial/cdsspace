/**
 * What an agent is here.
 *
 * Not a chat loop and not a thing that decides what to do next. Each agent
 * owns one step of the pipeline, runs on a schedule, looks for records in the
 * state its step cares about, and moves them one step on. The intelligence
 * sits in the step, not in the dispatch.
 *
 * They hand over through the records themselves. The sourcing agent leaves a
 * company that has never been researched; the verifying agent looks for
 * exactly that and leaves it verified; the address agent looks for verified
 * companies with no confirmed address. No agent calls another, and no queue
 * sits between them, so an agent that fails or is turned off stalls its own
 * step without losing anything or double-delivering anything.
 */
import type { AgentConfig } from "@/lib/agents/config";

export type AgentKey =
  | "client_onboarding"
  | "prospect_sourcing"
  | "prospect_research"
  | "prospect_verification"
  | "brand_validation"
  | "address_confirmation"
  | "claim_verification"
  | "proposal_writer"
  | "proposal_dispatch"
  | "deal_closing_reminder";

/** What one agent did to one record, for the ledger. */
export type AgentAction = {
  subjectType: "client" | "prospect_company" | "deal_prospect" | "deal_proposal" | "admin";
  subjectId: string;
  action: string;
  outcome: "done" | "skipped" | "failed" | "drafted";
  detail?: Record<string, unknown>;
};

export type AgentResult = {
  /** How many records it looked at. */
  examined: number;
  /** What it did, one entry per record it touched. */
  actions: AgentAction[];
  /** One line a person can read in the run list. */
  summary: string;
  /** Anything else worth keeping for the run detail. */
  detail?: Record<string, unknown>;
};

export type AgentContext = {
  config: AgentConfig;
  /**
   * The most this run may act on. Already the smaller of the per-run limit
   * and what is left of today's allowance, so an agent never has to work that
   * out for itself.
   */
  budget: number;
  /** True when the agent may reach outside: send the email, not draft it. */
  mayAct: boolean;
  /** Whether this subject has already been acted on, ever. */
  alreadyActed: (subjectType: string, subjectId: string, action: string) => Promise<boolean>;
  /** How many times this agent has done something today. */
  actedToday: (action?: string) => Promise<number>;
  /** Stop when the clock runs out rather than being killed mid-write. */
  outOfTime: () => boolean;
};

export type AgentDefinition = {
  key: AgentKey;
  label: string;
  description: string;
  /** The step before this one, so the chain can be shown as a chain. */
  handsOverFrom: AgentKey | null;
  handsOverTo: AgentKey | null;
  /** Whether this agent can send something to somebody outside the company. */
  reachesOutside: boolean;
  defaults: {
    scheduleMinutes: number;
    perRunLimit: number;
    dailyLimit: number;
    autonomy: "draft" | "act";
    instructions: string;
    settings: Record<string, unknown>;
  };
  run: (context: AgentContext) => Promise<AgentResult>;
};
