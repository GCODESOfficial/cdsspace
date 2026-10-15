import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { resolveAdminTeamMember } from "@/lib/admin-mobile";
import { clientCards, notifyClient, type ClientCard } from "@/lib/client-social";
import { describeTeamMessage } from "@/lib/team-chat-server";

/**
 * Client groups: group chats the super admin sets up with several clients.
 * They are ordinary group threads (team_chat_threads, kind 'group', marked
 * settings.client_group) with the clients in team_chat_client_participants,
 * so messages, attachments and calls run on the project-group machinery the
 * clients already use. Only the super admin creates or changes them.
 */

export type ClientGroup = {
  id: string;
  name: string;
  description: string | null;
  clients: ClientCard[];
  lastMessage: string;
  lastMessageAt: string | null;
  createdAt: string;
};

const MAX_CLIENTS = 100;

function cleanIds(value: unknown) {
  const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return Array.from(new Set((Array.isArray(value) ? value : []).map(String).filter((id) => pattern.test(id)))).slice(0, MAX_CLIENTS);
}

/** Only verified, active client accounts can be added. */
async function realClients(ids: string[]) {
  if (!ids.length) return [];
  const rows = await glashQuery<{ id: string }>(
    `select id from public.profiles where id = any($1::uuid[]) and email_verified_at is not null and coalesce(account_status, 'active') = 'active'`,
    [ids],
  );
  return rows.map((row) => row.id);
}

export async function listClientGroups(): Promise<ClientGroup[]> {
  const threads = await glashQuery<{ id: string; name: string; description: string | null; created_at: string; last_message_at: string | null }>(
    `select id, name, description, created_at, last_message_at
       from public.team_chat_threads
      where settings->>'client_group' = 'true' and archived_at is null
      order by coalesce(last_message_at, created_at) desc`,
  );
  if (!threads.length) return [];
  const ids = threads.map((thread) => thread.id);
  const [members, latest] = await Promise.all([
    glashQuery<{ thread_id: string; client_user_id: string }>(
      `select thread_id, client_user_id from public.team_chat_client_participants where thread_id = any($1::uuid[])`,
      [ids],
    ),
    glashQuery<Record<string, unknown> & { thread_id: string; created_at: string }>(
      `select distinct on (thread_id) id, thread_id, body, attachment_url, sticker_key, deleted_at, created_at
         from public.team_chat_messages where thread_id = any($1::uuid[])
        order by thread_id, created_at desc`,
      [ids],
    ),
  ]);
  const cards = await clientCards(members.map((row) => row.client_user_id));
  const latestBy = new Map(latest.map((row) => [row.thread_id, row]));
  return threads.map((thread) => {
    const last = latestBy.get(thread.id);
    return {
      id: thread.id,
      name: thread.name,
      description: thread.description,
      clients: members.filter((row) => row.thread_id === thread.id).map((row) => cards.get(row.client_user_id)).filter(Boolean) as ClientCard[],
      lastMessage: last ? describeTeamMessage(last as never) : "No messages yet",
      lastMessageAt: last?.created_at || thread.last_message_at || thread.created_at,
      createdAt: thread.created_at,
    };
  });
}

async function superAdminMemberId(email: string) {
  const member = await resolveAdminTeamMember({ role: "super_admin", email }).catch(() => null);
  return member?.id || null;
}

async function welcomeClients(threadId: string, name: string, clientIds: string[]) {
  await Promise.all(clientIds.map((userId) => notifyClient({
    userId,
    title: `You were added to ${name}`,
    message: "A group chat with CDS Space. Open Chat to say hello.",
    link: "/dashboard/messages",
  })));
}

export async function createClientGroup(input: { name: unknown; description?: unknown; clientIds: unknown; actorEmail: string }) {
  const name = String(input.name || "").trim().slice(0, 80);
  if (!name) return { error: "Give the group a name.", status: 400 } as const;
  const clientIds = await realClients(cleanIds(input.clientIds));
  if (clientIds.length < 1) return { error: "Choose at least one client.", status: 400 } as const;
  const description = String(input.description || "").trim().slice(0, 500) || null;
  const memberId = await superAdminMemberId(input.actorEmail);

  const thread = await glashMaybeOne<{ id: string }>(
    `insert into public.team_chat_threads (kind, name, description, created_by, includes_admin, visibility, settings)
     values ('group', $1, $2, $3, true, 'private', jsonb_build_object('client_group', true))
     returning id`,
    [name, description, memberId],
  );
  if (!thread) return { error: "The group could not be created.", status: 500 } as const;
  if (memberId) {
    await glashQuery(
      `insert into public.team_chat_participants (thread_id, team_member_id, role) values ($1, $2, 'owner') on conflict do nothing`,
      [thread.id, memberId],
    );
  }
  await glashQuery(
    `insert into public.team_chat_client_participants (thread_id, client_user_id, added_by)
     select $1, unnest($2::uuid[]), $3 on conflict do nothing`,
    [thread.id, clientIds, memberId],
  );
  void welcomeClients(thread.id, name, clientIds);
  return { id: thread.id } as const;
}

export async function updateClientGroup(input: { id: unknown; name?: unknown; description?: unknown; addClientIds?: unknown; removeClientIds?: unknown; actorEmail: string }) {
  const id = String(input.id || "");
  const group = await glashMaybeOne<{ id: string; name: string }>(
    `select id, name from public.team_chat_threads where id = $1::uuid and settings->>'client_group' = 'true' and archived_at is null`,
    [id],
  ).catch(() => null);
  if (!group) return { error: "That group no longer exists.", status: 404 } as const;

  const name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
  if (typeof input.name === "string" && !name) return { error: "A group needs a name.", status: 400 } as const;
  if (name || typeof input.description === "string") {
    await glashQuery(
      `update public.team_chat_threads set name = coalesce(nullif($2, ''), name), description = case when $3::boolean then nullif($4, '') else description end, updated_at = now() where id = $1`,
      [id, name, typeof input.description === "string", String(input.description || "").trim().slice(0, 500)],
    );
  }
  const memberId = await superAdminMemberId(input.actorEmail);
  const add = await realClients(cleanIds(input.addClientIds));
  if (add.length) {
    const added = await glashQuery<{ client_user_id: string }>(
      `insert into public.team_chat_client_participants (thread_id, client_user_id, added_by)
       select $1, unnest($2::uuid[]), $3 on conflict do nothing returning client_user_id`,
      [id, add, memberId],
    );
    void welcomeClients(id, name || group.name, added.map((row) => row.client_user_id));
  }
  const remove = cleanIds(input.removeClientIds);
  if (remove.length) {
    await glashQuery(`delete from public.team_chat_client_participants where thread_id = $1 and client_user_id = any($2::uuid[])`, [id, remove]);
  }
  return { id } as const;
}

/** Archived, not deleted: the conversation is kept, and leaves everyone's list. */
export async function archiveClientGroup(id: unknown, actorEmail: string) {
  const row = await glashMaybeOne<{ id: string }>(
    `update public.team_chat_threads set archived_at = now(), archived_by = $2, updated_at = now()
      where id = $1::uuid and settings->>'client_group' = 'true' and archived_at is null returning id`,
    [String(id || ""), actorEmail],
  ).catch(() => null);
  return row ? { id: row.id } as const : { error: "That group no longer exists.", status: 404 } as const;
}
