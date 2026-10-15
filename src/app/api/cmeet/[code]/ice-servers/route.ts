/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getToolActor } from "@/lib/team-tools-auth";
import { getClientAccountState } from "@/lib/client-account";
import { assertTrustedMutationOrigin, requestFingerprint } from "@/lib/intelligence/security";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { CMeetTurnError, generateCMeetIceServers } from "@/lib/cmeet-turn-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROOM_PATTERN = /^[A-Za-z0-9_-]{3,80}$/;
const PEER_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;

function json(body: Record<string, unknown>, status = 200, headers?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0", ...headers },
  });
}

function normalizeEmail(value: unknown) {
  return String(value || "").trim().toLowerCase();
}

function safeTokenMatch(provided: string, expected: string) {
  const supplied = Buffer.from(provided);
  const stored = Buffer.from(expected);
  return supplied.length === stored.length && crypto.timingSafeEqual(supplied, stored);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!assertTrustedMutationOrigin(req)) return json({ error: "Invalid request origin." }, 403);

  const { code } = await params;
  if (!ROOM_PATTERN.test(code)) return json({ error: "Invalid meeting room." }, 400);

  const body = await req.json().catch(() => null) as { peerId?: unknown; guestToken?: unknown } | null;
  const peerId = typeof body?.peerId === "string" ? body.peerId : "";
  const guestToken = typeof body?.guestToken === "string" && body.guestToken.length <= 512
    ? body.guestToken
    : "";
  if (!PEER_PATTERN.test(peerId)) return json({ error: "Invalid peer id." }, 400);

  const db = getSupabaseAdmin() as any;
  if (!db) return json({ error: "Meeting service is unavailable." }, 503);

  const { data: room, error: roomError } = await db
    .from("team_meetings")
    .select("id, status, approval_status, ended_at, created_by_client, guest_email, guest_token, members_only")
    .eq("room_code", code)
    .maybeSingle();
  if (roomError) return json({ error: "Could not verify the meeting." }, 503);
  if (!room) return json({ error: "Meeting not found." }, 404);
  if (room.status === "ended" || room.ended_at) return json({ error: "This meeting has ended." }, 410);
  if (room.approval_status !== "approved" || room.status === "pending_approval") {
    return json({ error: "This meeting is waiting for admin approval." }, 423);
  }

  const actor = await getToolActor();
  let authorized = Boolean(actor);

  const account = actor ? null : await getClientAccountState().catch(() => null);
  if (!authorized) {
    const accountEmail = normalizeEmail(account?.user?.email || account?.profile?.email);
    authorized = Boolean(
      account?.user?.id
      && (
        room.created_by_client === account.user.id
        || (accountEmail && accountEmail === normalizeEmail(room.guest_email))
      )
    );
  }

  // A friend the host invited by email.
  if (!authorized && account?.user?.id) {
    const { data: invitation } = await db
      .from("cmeet_client_invitations")
      .select("id")
      .eq("meeting_id", room.id)
      .eq("client_user_id", account.user.id)
      .is("dismissed_at", null)
      .maybeSingle();
    authorized = Boolean(invitation?.id);
  }

  // A client's own meeting is for CDS Space accounts only.
  if (room.members_only && !actor && !account?.user?.id) {
    return json({ error: "This meeting is only open to CDS Space accounts. Sign in to join." }, 403);
  }

  if (!authorized && guestToken && room.guest_token) {
    authorized = safeTokenMatch(guestToken, String(room.guest_token));
  }

  if (!authorized) {
    const { data: admission } = await db
      .from("cmeet_join_requests")
      .select("status")
      .eq("room_code", code)
      .eq("peer_id", peerId)
      .maybeSingle();
    authorized = admission?.status === "admitted";
  }

  if (!authorized) return json({ error: "You must be admitted before joining this meeting." }, 403);

  const limit = checkIntelligenceRateLimit(
    `cmeet-turn:${code}:${peerId}:${requestFingerprint(req)}`,
    12,
    60 * 60 * 1000,
  );
  if (!limit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return json({ error: "Too many relay requests. Please retry shortly." }, 429, { "Retry-After": String(retryAfter) });
  }

  try {
    const iceServers = await generateCMeetIceServers();
    return json({ ok: true, iceServers });
  } catch (error) {
    if (error instanceof CMeetTurnError && error.kind === "not_configured") {
      return json({ error: "Meeting relay is not configured." }, 503);
    }
    return json({ error: "Meeting relay is temporarily unavailable." }, 502);
  }
}
