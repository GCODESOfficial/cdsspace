// Mobile app: The client's own cMeet rooms; POST takes invite_emails[] and include_team.
// Same handler as /api/client/cmeet; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { GET, POST } from "@/app/api/client/cmeet/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
