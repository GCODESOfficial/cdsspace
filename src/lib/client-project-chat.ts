import "server-only";

import { getClientAccountState } from "@/lib/client-account";
import { getGlashDbAdmin } from "@/lib/glashdb";

export async function getClientChatContext() {
  const account = await getClientAccountState();
  const db = getGlashDbAdmin() as any;
  if (!account || !db) return null;
  return { account, db };
}

/** A group of clients created by the super admin (no project behind it). */
export function isClientGroupThread(thread: { settings?: unknown } | null | undefined) {
  const settings = thread?.settings && typeof thread.settings === "object" ? thread.settings as Record<string, unknown> : {};
  return settings.client_group === true;
}

export async function getClientProjectThread(
  db: any,
  clientUserId: string,
  threadId: string,
) {
  const [{ data: participant }, { data: thread }] = await Promise.all([
    db
      .from("team_chat_client_participants")
      .select("thread_id, client_user_id, last_read_at, joined_at")
      .eq("thread_id", threadId)
      .eq("client_user_id", clientUserId)
      .maybeSingle(),
    db
      .from("team_chat_threads")
      .select("id, name, kind, project_id, includes_admin, is_announcement_only, created_at, archived_at, settings")
      .eq("id", threadId)
      .maybeSingle(),
  ]);

  // A project's group, or a client group the super admin set up.
  if (!participant || !(thread?.project_id || isClientGroupThread(thread))) return null;
  return { participant, thread };
}

