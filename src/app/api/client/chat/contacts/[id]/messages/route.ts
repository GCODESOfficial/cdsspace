import { after, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { clientDisplayName, notifyClient } from "@/lib/client-social";
import { threadForMember } from "@/lib/client-direct-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

async function context(id: string) {
  const account = await getClientAccountState().catch(() => null);
  if (!account?.user?.id) return { error: json({ ok: false, error: "Unauthorized" }, 401) } as const;
  const thread = await threadForMember(id, account.user.id);
  if (!thread) return { error: json({ ok: false, error: "That chat no longer exists." }, 404) } as const;
  return { account, userId: account.user.id as string, thread } as const;
}

/** The conversation, marked read. Messages only exist once a request is accepted. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const resolved = await context((await params).id);
  if ("error" in resolved) return resolved.error;
  const { thread, userId } = resolved;
  const messages = thread.status === "accepted" || thread.status === "blocked"
    ? await glashQuery<{ id: string; sender_id: string; body: string; created_at: string }>(
      `select id, sender_id, body, created_at from public.client_direct_messages
        where thread_id = $1 and deleted_at is null
        order by created_at desc limit 300`,
      [thread.id],
    )
    : [];
  const column = thread.requester_id === userId ? "requester_last_read_at" : "recipient_last_read_at";
  await glashQuery(`update public.client_direct_threads set ${column} = now() where id = $1`, [thread.id]).catch(() => undefined);
  return json({
    ok: true,
    status: thread.status,
    messages: messages.reverse().map((message) => ({ id: message.id, body: message.body, createdAt: message.created_at, mine: message.sender_id === userId })),
  });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const resolved = await context((await params).id);
  if ("error" in resolved) return resolved.error;
  const { thread, userId, account } = resolved;
  if (thread.status !== "accepted") {
    return json({ ok: false, error: thread.status === "pending" ? "You can message each other once the request is accepted." : "You can no longer message this person." }, 409);
  }
  const body = String((await req.json().catch(() => ({}))).body || "").trim().slice(0, 4000);
  if (!body) return json({ ok: false, error: "Write a message first." }, 400);
  const limited = checkIntelligenceRateLimit(`client-direct-message:${userId}`, 120, 60 * 1000);
  if (!limited.allowed) return json({ ok: false, error: "You are sending messages very quickly. Wait a moment." }, 429);

  const previous = await glashMaybeOne<{ created_at: string; sender_id: string }>(
    `select created_at, sender_id from public.client_direct_messages where thread_id = $1 and deleted_at is null order by created_at desc limit 1`,
    [thread.id],
  );
  const message = await glashMaybeOne<{ id: string; created_at: string }>(
    `insert into public.client_direct_messages (thread_id, sender_id, body) values ($1, $2, $3) returning id, created_at`,
    [thread.id, userId, body],
  );
  const mine = thread.requester_id === userId ? "requester_last_read_at" : "recipient_last_read_at";
  await glashQuery(`update public.client_direct_threads set last_message_at = now(), ${mine} = now() where id = $1`, [thread.id]);

  // One notification per burst: only when the other person had caught up, so
  // a run of quick messages does not ring their phone for every line.
  const otherId = thread.requester_id === userId ? thread.recipient_id : thread.requester_id;
  const theirRead = thread.requester_id === userId ? thread.recipient_last_read_at : thread.requester_last_read_at;
  const caughtUp = !previous || previous.sender_id !== userId || (theirRead && new Date(theirRead) >= new Date(previous.created_at));
  if (caughtUp) {
    const name = clientDisplayName(account.profile || {});
    after(() => notifyClient({ userId: otherId, title: `New message from ${name}`, message: body.length > 120 ? `${body.slice(0, 120)}...` : body, link: "/dashboard/messages" }));
  }
  return json({ ok: true, message: { id: message?.id, body, createdAt: message?.created_at, mine: true } });
}
