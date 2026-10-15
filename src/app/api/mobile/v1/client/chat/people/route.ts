// Mobile app: Client-to-client chats: list, start one by email, accept/decline/block/unblock.
// Same handler as /api/client/chat/contacts; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { GET, POST, PATCH } from "@/app/api/client/chat/contacts/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
