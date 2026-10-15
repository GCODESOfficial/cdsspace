// Mobile app: Messages in one client-to-client chat (GET also marks it read).
// Same handler as /api/client/chat/contacts/[id]/messages; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { GET, POST } from "@/app/api/client/chat/contacts/[id]/messages/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
