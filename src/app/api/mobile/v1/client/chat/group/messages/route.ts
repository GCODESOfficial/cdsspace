// Mobile app: Messages in a project group or client group (?threadId= / body.threadId).
// Same handler as /api/client/chat/project/messages; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { GET, POST } from "@/app/api/client/chat/project/messages/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
