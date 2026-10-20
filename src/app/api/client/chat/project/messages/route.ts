/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse, after } from "next/server";
import { getClientChatContext, getClientProjectThread } from "@/lib/client-project-chat";
import {
  hydrateTeamMessages,
  TEAM_CHAT_MESSAGE_COLUMNS,
} from "@/lib/team-chat-server";
import { resolveChatSticker } from "@/lib/chat-sticker-server";
import { pushToPhones, teamMemberSubjects } from "@/lib/mobile-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const context = await getClientChatContext();
  if (!context) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const threadId = searchParams.get("threadId") || "";
  if (!threadId) return NextResponse.json({ ok: false, error: "threadId required" }, { status: 400 });

  const { account, db } = context;
  const access = await getClientProjectThread(db, account.user.id, threadId);
  if (!access) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });

  const { data, error } = await db
    .from("team_chat_messages")
    .select(TEAM_CHAT_MESSAGE_COLUMNS)
    .eq("thread_id", threadId)
    // The latest 200, shown oldest first: ascending with a limit returned the
    // first 200 ever sent, so a long project chat never showed its new messages.
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  data?.reverse();

  // Mark read alongside loading the senders (the app polls this every few seconds).
  const [messages] = await Promise.all([
    hydrateTeamMessages((data || []) as any[]),
    db
      .from("team_chat_client_participants")
      .update({ last_read_at: new Date().toISOString() })
      .eq("thread_id", threadId)
      .eq("client_user_id", account.user.id),
  ]);
  return NextResponse.json({ ok: true, messages });
}

export async function POST(req: Request) {
  const context = await getClientChatContext();
  if (!context) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { account, db } = context;
  const payload = await req.json().catch(() => ({}));
  const threadId = String(payload.threadId || "");
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  const sticker = await resolveChatSticker(db, payload.stickerKey);
  const attachmentUrl = sticker?.attachmentUrl || (typeof payload.attachmentUrl === "string" ? payload.attachmentUrl : null);
  const replyToMessageId = typeof payload.replyToMessageId === "string" && payload.replyToMessageId
    ? payload.replyToMessageId
    : null;
  if (!threadId || (!body && !attachmentUrl && !sticker)) {
    return NextResponse.json({ ok: false, error: "A thread and message are required" }, { status: 400 });
  }

  const access = await getClientProjectThread(db, account.user.id, threadId);
  if (!access) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  if (access.thread.is_announcement_only) {
    return NextResponse.json({ ok: false, error: "This project channel is read-only." }, { status: 403 });
  }

  if (replyToMessageId) {
    const { data: replyTarget } = await db
      .from("team_chat_messages")
      .select("id, thread_id")
      .eq("id", replyToMessageId)
      .maybeSingle();
    if (!replyTarget || replyTarget.thread_id !== threadId) {
      return NextResponse.json({ ok: false, error: "The message being replied to is not in this project chat." }, { status: 400 });
    }
  }

  const { data: message, error } = await db
    .from("team_chat_messages")
    .insert({
      thread_id: threadId,
      sender_id: null,
      client_user_id: account.user.id,
      sender_is_admin: false,
      body: body || null,
      attachment_url: attachmentUrl,
      sticker_key: sticker?.stickerKey || null,
      message_type: sticker ? "sticker" : attachmentUrl ? "file" : "text",
      metadata: sticker?.metadata || {},
      delivery_status: "sent",
      sent_at: new Date().toISOString(),
      file_name: typeof payload.fileName === "string" ? payload.fileName : null,
      file_size_bytes: Number.isFinite(Number(payload.fileSizeBytes)) ? Number(payload.fileSizeBytes) : null,
      mime_type: sticker?.mimeType || (typeof payload.mimeType === "string" ? payload.mimeType : null),
      reply_to_message_id: replyToMessageId,
    })
    .select(TEAM_CHAT_MESSAGE_COLUMNS)
    .single();
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  const senderName = account.profile.full_name || account.profile.company_name || account.profile.email || "Client";
  // The message is saved: notify the team after the response has gone.
  after(async () => {
    const { data: participants } = await db
      .from("team_chat_participants")
      .select("team_member_id")
      .eq("thread_id", threadId);
    const notificationRows = (participants || []).map((participant: any) => ({
      recipient_id: participant.team_member_id,
      kind: "chat_message",
      title: `${senderName} · ${access.thread.name || "Project chat"}`,
      body: body.slice(0, 120) || "Attachment",
      link: `/team/chat?thread=${threadId}`,
      thread_id: threadId,
      actor_member_id: null,
      actor_is_admin: false,
    }));
    if (notificationRows.length) await db.from("team_notifications").insert(notificationRows);
    // Straight to the team's phones (and the admin's, when they are in the chat).
    const memberIds = (participants || []).map((participant: any) => participant.team_member_id).filter(Boolean);
    await pushToPhones(
      teamMemberSubjects(memberIds),
      {
        title: `${senderName} in ${access.thread.name || "Project chat"}`,
        body: body.slice(0, 180) || "Attachment",
        url: `/team/chat?thread=${threadId}`,
        tag: `thread-${threadId}`,
      },
      { superAdmin: Boolean(access.thread.includes_admin) },
    );
  });

  const [hydrated] = await hydrateTeamMessages([message]);
  return NextResponse.json({ ok: true, message: hydrated });
}
