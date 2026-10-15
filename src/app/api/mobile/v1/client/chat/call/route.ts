// Mobile app: Start a voice or video call from a chat thread (targetKind direct or project).
// Same handler as /api/client/chat/call; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { POST } from "@/app/api/client/chat/call/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
