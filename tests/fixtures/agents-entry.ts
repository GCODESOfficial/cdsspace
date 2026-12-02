// Test entry point: the agent runtime's rules, without the database.
export { AGENTS, agentByKey } from "@/lib/agents/registry";
export { agentIsDue } from "@/lib/agents/config";
export { businessDaysBetween } from "@/lib/agents/outreach";
export { resolveCompanyClock, clockStatus } from "@/lib/business-hours";
export { researchAgent } from "@/lib/agents/research";
