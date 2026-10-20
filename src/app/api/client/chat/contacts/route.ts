import { after, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { clientDisplayName, findClientByEmail, isPlausibleEmail, normalizeClientEmail, notifyClient } from "@/lib/client-social";
import { conversationsFor, REASK_AFTER_DAYS, threadForMember, threadForPair } from "@/lib/client-direct-chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });
const CHAT_LINK = "/dashboard/messages";

async function me() {
  const account = await getClientAccountState().catch(() => null);
  if (!account?.user?.id) return null;
  return { id: account.user.id as string, name: clientDisplayName(account.profile || {}), email: normalizeClientEmail(account.profile?.email || account.user.email) };
}

/** The client's people: accepted chats, requests they sent, and requests waiting for them. */
export async function GET() {
  const viewer = await me();
  if (!viewer) return json({ ok: false, error: "Unauthorized" }, 401);
  return json({ ok: true, conversations: await conversationsFor(viewer.id) });
}

/** Start a chat with someone by the email they use on CDS Space. */
export async function POST(req: Request) {
  const viewer = await me();
  if (!viewer) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await req.json().catch(() => ({}));
  const email = normalizeClientEmail(body.email);
  const intro = typeof body.intro === "string" ? body.intro.trim().slice(0, 280) : "";
  if (!isPlausibleEmail(email)) return json({ ok: false, error: "Enter the email address they use on CDS Space." }, 400);
  if (email === viewer.email) return json({ ok: false, error: "That is your own email address." }, 400);

  // Looking people up by email is limited, so the box cannot be used to test
  // which addresses have accounts.
  const limited = checkIntelligenceRateLimit(`client-chat-request:${viewer.id}`, 20, 24 * 60 * 60 * 1000);
  if (!limited.allowed) return json({ ok: false, error: "You have started a lot of chats today. Try again tomorrow." }, 429);

  const NOT_FOUND = "No CDS Space account uses that email. Ask them to sign up, then try again.";
  // The app offers to invite them when it sees this code. A block answers the same way,
  // so being blocked still looks like any unknown address.
  const notFound = () => json({ ok: false, error: NOT_FOUND, code: "NO_ACCOUNT" }, 404);
  const other = await findClientByEmail(email);
  if (!other) return notFound();

  const existing = await threadForPair(viewer.id, other.id);
  if (existing) {
    if (existing.status === "accepted") return json({ ok: true, id: existing.id, status: "accepted" });
    if (existing.status === "blocked") {
      // Being blocked is never revealed: it looks like any unknown address.
      if (existing.blocked_by !== viewer.id) return notFound();
      return json({ ok: false, error: "You blocked this person. Unblock them from your chat list first." }, 409);
    }
    if (existing.status === "pending") {
      if (existing.requester_id === viewer.id) return json({ ok: true, id: existing.id, status: "pending", message: "Your request is still waiting for them to accept." });
      // They already asked us: starting a chat back is accepting it.
      await glashQuery(`update public.client_direct_threads set status = 'accepted', responded_at = now() where id = $1`, [existing.id]);
      after(() => notifyClient({ userId: other.id, title: `${viewer.name} accepted your chat request`, message: "You can now message each other.", link: CHAT_LINK }));
      return json({ ok: true, id: existing.id, status: "accepted" });
    }
    // Declined. The person who declined may start one any time; the person
    // who was declined has to wait a while before asking again.
    if (existing.requester_id === viewer.id) {
      const since = Date.now() - new Date(existing.responded_at || existing.created_at).getTime();
      if (since < REASK_AFTER_DAYS * 24 * 60 * 60 * 1000) {
        return json({ ok: false, error: "They are not taking chat requests from you right now." }, 409);
      }
    }
    await glashQuery(
      `update public.client_direct_threads
          set requester_id = $2, recipient_id = $3, status = 'pending', intro = $4, created_at = now(),
              responded_at = null, blocked_by = null
        where id = $1`,
      [existing.id, viewer.id, other.id, intro || null],
    );
    after(() => notifyClient({ userId: other.id, title: `${viewer.name} wants to chat with you`, message: intro || "Open Chat to accept or decline.", link: CHAT_LINK }));
    return json({ ok: true, id: existing.id, status: "pending" });
  }

  const created = await glashMaybeOne<{ id: string }>(
    `insert into public.client_direct_threads (requester_id, recipient_id, intro)
     values ($1, $2, $3)
     on conflict do nothing
     returning id`,
    [viewer.id, other.id, intro || null],
  );
  if (!created) {
    const raced = await threadForPair(viewer.id, other.id);
    return json({ ok: true, id: raced?.id, status: raced?.status || "pending" });
  }
  after(() => notifyClient({ userId: other.id, title: `${viewer.name} wants to chat with you`, message: intro || "Open Chat to accept or decline.", link: CHAT_LINK }));
  return json({ ok: true, id: created.id, status: "pending" });
}

/** Accept, decline, block or unblock. */
export async function PATCH(req: Request) {
  const viewer = await me();
  if (!viewer) return json({ ok: false, error: "Unauthorized" }, 401);
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const thread = await threadForMember(String(body.id || ""), viewer.id);
  if (!thread) return json({ ok: false, error: "That chat no longer exists." }, 404);
  const otherId = thread.requester_id === viewer.id ? thread.recipient_id : thread.requester_id;

  if (action === "accept" || action === "decline") {
    if (thread.status !== "pending" || thread.recipient_id !== viewer.id) {
      return json({ ok: false, error: "There is no request waiting for you here." }, 409);
    }
    const status = action === "accept" ? "accepted" : "declined";
    await glashQuery(`update public.client_direct_threads set status = $2, responded_at = now() where id = $1`, [thread.id, status]);
    // A decline is not announced; an acceptance is.
    if (status === "accepted") {
      after(() => notifyClient({ userId: otherId, title: `${viewer.name} accepted your chat request`, message: "You can now message each other.", link: CHAT_LINK }));
    }
    return json({ ok: true, status });
  }

  if (action === "block") {
    await glashQuery(`update public.client_direct_threads set status = 'blocked', blocked_by = $2, responded_at = now() where id = $1`, [thread.id, viewer.id]);
    return json({ ok: true, status: "blocked" });
  }

  if (action === "unblock") {
    if (thread.status !== "blocked" || thread.blocked_by !== viewer.id) return json({ ok: false, error: "You have not blocked this person." }, 409);
    // Unblocking does not reopen the chat by itself: either of you can ask again.
    await glashQuery(`update public.client_direct_threads set status = 'declined', blocked_by = null, responded_at = now() - interval '${REASK_AFTER_DAYS} days', requester_id = $2, recipient_id = $3 where id = $1`, [thread.id, otherId, viewer.id]);
    return json({ ok: true, status: "declined" });
  }

  return json({ ok: false, error: "Unknown action." }, 400);
}
