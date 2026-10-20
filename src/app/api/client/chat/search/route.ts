/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { getClientChatContext, getClientProjectThread } from "@/lib/client-project-chat";
import { glashQuery } from "@/lib/glashdb/postgres";
import { threadForMember } from "@/lib/client-direct-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const likeTerm = (query: string) => `%${query.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * Search one of the client's conversations, however far back (the app only holds the
 * latest messages):
 *   ?q=<2+ characters>&kind=direct              their chat with CDS Space
 *   ?q=…&kind=project&threadId=<team thread>    a project group they are in
 *   ?q=…&kind=people&threadId=<direct thread>   a chat with another client
 * → { results: [{ id, body, file_name, sender, mine, created_at }] }, newest first.
 */
export async function GET(req: Request) {
  const context = await getClientChatContext();
  if (!context) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
  const kind = url.searchParams.get("kind") || "direct";
  const threadId = url.searchParams.get("threadId") || "";
  if (q.length < 2) return NextResponse.json({ ok: true, results: [] });
  const userId = context.account.user.id as string;
  const term = likeTerm(q);
  const headers = { "Cache-Control": "private, no-store" };

  if (kind === "project") {
    if (!UUID.test(threadId) || !(await getClientProjectThread(context.db, userId, threadId))) {
      return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }
    const rows = await glashQuery<any>(
      `select m.id, m.body, m.file_name, m.created_at, m.client_user_id,
              coalesce(tm.full_name, case when m.sender_is_admin then 'CDS Space' end, cp.full_name, 'Member') as sender
         from public.team_chat_messages m
         left join public.team_members tm on tm.id = m.sender_id
         left join public.profiles cp on cp.id = m.client_user_id
        where m.thread_id = $1 and m.deleted_at is null
          and (m.body ilike $2 or coalesce(m.file_name, '') ilike $2)
        order by m.created_at desc limit 50`,
      [threadId, term],
    );
    return NextResponse.json({
      ok: true,
      results: rows.map((r: any) => ({ id: r.id, body: r.body || "", file_name: r.file_name, sender: r.sender, mine: r.client_user_id === userId, created_at: r.created_at })),
    }, { headers });
  }

  if (kind === "people") {
    const thread = UUID.test(threadId) ? await threadForMember(threadId, userId) : null;
    if (!thread) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    const rows = await glashQuery<any>(
      `select id, body, sender_id, created_at from public.client_direct_messages
        where thread_id = $1 and deleted_at is null and body ilike $2
        order by created_at desc limit 50`,
      [threadId, term],
    );
    return NextResponse.json({
      ok: true,
      results: rows.map((r: any) => ({ id: r.id, body: r.body, file_name: null, sender: null, mine: r.sender_id === userId, created_at: r.created_at })),
    }, { headers });
  }

  const rows = await glashQuery<any>(
    `select id, message, file_name, sender_role, created_at from public.chat_messages
      where room_id = $1 and deleted_at is null
        and (message ilike $2 or coalesce(file_name, '') ilike $2 or coalesce(voice_transcript, '') ilike $2)
      order by created_at desc limit 50`,
    [`client_${userId}`, term],
  );
  return NextResponse.json({
    ok: true,
    results: rows.map((r: any) => ({ id: r.id, body: r.message || "", file_name: r.file_name, sender: r.sender_role === "admin" ? "CDS Space" : null, mine: r.sender_role !== "admin", created_at: r.created_at })),
  }, { headers });
}
