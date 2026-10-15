// Mobile app: Super admin only: list, create, change and archive client groups.
// Same handler as /api/admin/client-groups; the app's Bearer token is
// accepted by the same session helpers the web uses.
export { GET, POST, PATCH, DELETE } from "@/app/api/admin/client-groups/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
