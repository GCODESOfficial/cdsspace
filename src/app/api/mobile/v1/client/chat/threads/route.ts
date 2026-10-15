// Mobile app: The client's CDS Space thread, project groups and client groups (isClientGroup).
// Same handler as /api/client/chat/threads; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { GET } from "@/app/api/client/chat/threads/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
