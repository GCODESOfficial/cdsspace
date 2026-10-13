/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getChatViewer, viewerDisplayName, viewerMemberId } from "@/lib/team-chat-auth";
import { canViewTeamThread } from "@/lib/team-chat-server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The roster of a group conversation: who is in it, who can be added, and the
 * add and remove actions.
 *
 * Team members and clients are separate tables (team_chat_participants and
 * team_chat_client_participants), so both are read and written here and the
 * panel shows them as one list. Direct messages have no roster to manage.
 */

type Access = {
  viewer: NonNullable<Awaited<ReturnType<typeof getChatViewer>>>;
  thread: { id: string; kind: string; name: string | null; created_by: string | null; project_id: string | null };
  /** May add and remove team members. */
  canManage: boolean;
  /** May add and remove clients. Narrower: management only. */
  canManageClients: boolean;
};

async function resolveAccess(threadId: string): Promise<Access | NextResponse> {
  const viewer = await getChatViewer();
  if (!viewer) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (!threadId) return NextResponse.json({ ok: false, error: "threadId required" }, { status: 400 });

  const thread = await glashMaybeOne<Access["thread"]>(
    "select id, kind, name, created_by, project_id from public.team_chat_threads where id = $1",
    [threadId],
  );
  if (!thread) return NextResponse.json({ ok: false, error: "Conversation not found" }, { status: 404 });
  if (!(await canViewTeamThread(viewer, threadId))) {
    return NextResponse.json({ ok: false, error: "You are not in this conversation." }, { status: 403 });
  }

  const memberId = viewerMemberId(viewer);
  const isManagement = viewer.kind === "admin" || (viewer.kind === "team" && !!viewer.session.is_sub_admin);
  const isCreator = !!memberId && thread.created_by === memberId;
  return { viewer, thread, canManage: isManagement || isCreator, canManageClients: isManagement };
}

const MEMBER_FIELDS = "m.id, m.full_name, m.username, m.avatar_url, m.role_title, m.department";

async function roster(threadId: string) {
  const [members, clients] = await Promise.all([
    glashQuery<any>(
      `select ${MEMBER_FIELDS}, p.role, p.joined_at
         from public.team_chat_participants p
         join public.team_members m on m.id = p.team_member_id
        where p.thread_id = $1
        order by case when p.role = 'owner' then 0 else 1 end, m.full_name`,
      [threadId],
    ),
    glashQuery<any>(
      `select pr.id, pr.full_name, pr.company_name, pr.email, pr.avatar_url, c.joined_at, c.added_by
         from public.team_chat_client_participants c
         join public.profiles pr on pr.id = c.client_user_id
        where c.thread_id = $1
        order by coalesce(pr.full_name, pr.company_name, pr.email)`,
      [threadId],
    ),
  ]);
  return {
    members: (members || []).map((row: any) => ({
      id: row.id,
      name: row.full_name || row.username || "Team member",
      avatar_url: row.avatar_url || null,
      role_title: row.role_title || null,
      department: row.department || null,
      role: row.role || "member",
      joined_at: row.joined_at || null,
    })),
    clients: (clients || []).map((row: any) => ({
      id: row.id,
      name: row.full_name || row.company_name || row.email || "Client",
      email: row.email || null,
      avatar_url: row.avatar_url || null,
      joined_at: row.joined_at || null,
    })),
  };
}

// GET - the roster, plus everyone still addable, so the panel needs one call.
export async function GET(req: NextRequest) {
  const access = await resolveAccess(String(req.nextUrl.searchParams.get("threadId") || ""));
  if (access instanceof NextResponse) return access;
  const { thread, canManage, canManageClients } = access;

  const current = await roster(thread.id);
  const memberIds = current.members.map((entry) => entry.id);
  const clientIds = current.clients.map((entry) => entry.id);

  // Only someone who can change the roster needs the list of candidates, and a
  // client list is never handed to a viewer who cannot add one.
  const [memberCandidates, clientCandidates] = await Promise.all([
    canManage
      ? glashQuery<any>(
        `select ${MEMBER_FIELDS}
           from public.team_members m
          where m.is_active = true
            and not (m.id = any($1::uuid[]))
          order by m.full_name`,
        [memberIds],
      )
      : Promise.resolve([]),
    canManageClients && thread.project_id
      ? glashQuery<any>(
        `select pr.id, pr.full_name, pr.company_name, pr.email, pr.avatar_url
           from public.profiles pr
          where coalesce(pr.email, '') <> ''
            -- A suspended or closed account is never offered as someone to add.
            and pr.account_status = 'active'
            and pr.is_active = true
            and not (pr.id = any($1::uuid[]))
          order by coalesce(pr.full_name, pr.company_name, pr.email)
          limit 400`,
        [clientIds],
      )
      : Promise.resolve([]),
  ]);

  return NextResponse.json({
    ok: true,
    thread: { id: thread.id, kind: thread.kind, name: thread.name, project_id: thread.project_id },
    can_manage: canManage,
    can_manage_clients: canManageClients && !!thread.project_id,
    clients_need_project: !thread.project_id,
    ...current,
    candidates: {
      members: (memberCandidates || []).map((row: any) => ({
        id: row.id,
        name: row.full_name || row.username || "Team member",
        avatar_url: row.avatar_url || null,
        role_title: row.role_title || null,
        department: row.department || null,
      })),
      clients: (clientCandidates || []).map((row: any) => ({
        id: row.id,
        name: row.full_name || row.company_name || row.email || "Client",
        email: row.email || null,
        avatar_url: row.avatar_url || null,
      })),
    },
  });
}

const UUIDS = (value: unknown) => (Array.isArray(value) ? value : [])
  .map((entry) => String(entry))
  .filter((entry) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry));

// POST - add team members and clients. Adding an existing one changes nothing.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const access = await resolveAccess(String(body?.threadId || body?.thread_id || ""));
  if (access instanceof NextResponse) return access;
  const { viewer, thread, canManage, canManageClients } = access;

  if (thread.kind === "direct") {
    return NextResponse.json({ ok: false, error: "A direct message has no members to add." }, { status: 400 });
  }
  const memberIds = UUIDS(body?.memberIds);
  const clientIds = UUIDS(body?.clientIds);
  if (!memberIds.length && !clientIds.length) {
    return NextResponse.json({ ok: false, error: "Pick at least one person to add." }, { status: 400 });
  }
  if (memberIds.length && !canManage) {
    return NextResponse.json({ ok: false, error: "You do not manage this conversation." }, { status: 403 });
  }
  if (clientIds.length && !canManageClients) {
    return NextResponse.json({ ok: false, error: "Only an admin can add a client to a conversation." }, { status: 403 });
  }
  // The client portal lists a shared conversation by its project, so a client
  // added to a group with no project would never actually see it. Refusing is
  // honest; storing the row would not be.
  if (clientIds.length && !thread.project_id) {
    return NextResponse.json(
      { ok: false, error: "Only a project conversation can be shared with a client. Create this group from the project to add one." },
      { status: 400 },
    );
  }

  if (memberIds.length) {
    // Only active members, so a closed account cannot be added back in.
    await glashQuery(
      `insert into public.team_chat_participants (thread_id, team_member_id, role)
       select $1, m.id, 'member' from public.team_members m
        where m.id = any($2::uuid[]) and m.is_active = true
       on conflict (thread_id, team_member_id) do nothing`,
      [thread.id, memberIds],
    );
  }
  if (clientIds.length) {
    await glashQuery(
      `insert into public.team_chat_client_participants (thread_id, client_user_id, added_by)
       select $1, pr.id, $3 from public.profiles pr where pr.id = any($2::uuid[])
       on conflict (thread_id, client_user_id) do nothing`,
      [thread.id, clientIds, viewerDisplayName(viewer)],
    );
    // A conversation a client can read is one an admin is accountable for.
    await glashQuery(
      "update public.team_chat_threads set includes_admin = true, updated_at = now() where id = $1",
      [thread.id],
    );
  }

  return NextResponse.json({ ok: true, ...(await roster(thread.id)) });
}

// DELETE - remove one team member or one client.
export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const access = await resolveAccess(String(body?.threadId || body?.thread_id || ""));
  if (access instanceof NextResponse) return access;
  const { thread, canManage, canManageClients, viewer } = access;

  const memberId = UUIDS([body?.memberId])[0] || null;
  const clientId = UUIDS([body?.clientId])[0] || null;
  if (!memberId && !clientId) {
    return NextResponse.json({ ok: false, error: "Pick someone to remove." }, { status: 400 });
  }

  if (memberId) {
    // Leaving a group yourself needs no management rights.
    const leavingSelf = memberId === viewerMemberId(viewer);
    if (!canManage && !leavingSelf) {
      return NextResponse.json({ ok: false, error: "You do not manage this conversation." }, { status: 403 });
    }
    if (thread.created_by && memberId === thread.created_by && !leavingSelf) {
      return NextResponse.json({ ok: false, error: "The person who created this group cannot be removed from it." }, { status: 400 });
    }
    await glashQuery(
      "delete from public.team_chat_participants where thread_id = $1 and team_member_id = $2",
      [thread.id, memberId],
    );
  }
  if (clientId) {
    if (!canManageClients) {
      return NextResponse.json({ ok: false, error: "Only an admin can remove a client from a conversation." }, { status: 403 });
    }
    await glashQuery(
      "delete from public.team_chat_client_participants where thread_id = $1 and client_user_id = $2",
      [thread.id, clientId],
    );
  }

  return NextResponse.json({ ok: true, ...(await roster(thread.id)) });
}
