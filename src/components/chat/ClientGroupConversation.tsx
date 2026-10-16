"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Send, Users } from "lucide-react";
import { appAlert } from "@/lib/app-notify";
import type { AdminClientGroup } from "@/components/chat/AdminClientGroups";

/**
 * A client group, read and answered on the client board.
 *
 * Opening one used to send the reader to the team chat page, which is a
 * different board with different controls, for a conversation that belongs to
 * the client side. The messages live in the shared thread store, so this talks
 * to that store directly and keeps the group where it was opened.
 */

type GroupMessage = {
  id: string;
  body: string | null;
  attachment_url: string | null;
  sender_is_admin: boolean;
  sender_name?: string | null;
  created_at: string;
  deleted_at?: string | null;
};

function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function ClientGroupConversation({
  group,
  onManage,
}: {
  group: AdminClientGroup;
  onManage: () => void;
}) {
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const response = await fetch(`/api/team/chat/messages?threadId=${encodeURIComponent(group.id)}&limit=50`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (response.ok && payload.ok !== false) setMessages(payload.messages || []);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [group.id]);

  useEffect(() => { void load(); }, [load]);

  // The rest of the product polls rather than holding a socket open, so this
  // follows the same rhythm and pauses when the tab is in the background.
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 10_000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [messages.length]);

  async function send() {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const response = await fetch("/api/team/chat/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ threadId: group.id, body }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.ok === false) throw new Error(payload.error || "The message could not be sent.");
      setDraft("");
      await load(true);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The message could not be sent.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-[#2a3578]/60 px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#2a3578] text-[#5BA8FF]">
            <Users className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold text-white">{group.name}</h2>
            <p className="truncate text-[11.5px] text-white/50">
              {group.clients.length} {group.clients.length === 1 ? "client" : "clients"}
              {group.clients.length > 0 ? `: ${group.clients.map((client) => client.name).join(", ")}` : ""}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onManage}
          className="shrink-0 rounded-xl border border-white/15 px-3 py-1.5 text-[11.5px] font-semibold text-white/70 transition hover:bg-white/10 hover:text-white"
        >
          Manage group
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {loading ? (
          <div className="grid h-full place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#5BA8FF]" /></div>
        ) : messages.length === 0 ? (
          <p className="mt-10 text-center text-[12.5px] text-white/40">No messages in this group yet.</p>
        ) : (
          <ul className="space-y-3">
            {messages.filter((message) => !message.deleted_at).map((message) => (
              <li key={message.id} className={`flex ${message.sender_is_admin ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[75%] rounded-2xl px-3.5 py-2.5 ${message.sender_is_admin ? "bg-[#0A4FE8] text-white" : "bg-[#222d6b] text-white/90"}`}>
                  {!message.sender_is_admin && message.sender_name && (
                    <p className="mb-0.5 text-[10.5px] font-semibold text-[#9fcaff]">{message.sender_name}</p>
                  )}
                  {message.body && <p className="whitespace-pre-wrap text-[13px] leading-5">{message.body}</p>}
                  {message.attachment_url && (
                    <a href={message.attachment_url} target="_blank" rel="noreferrer" className="mt-1 block text-[11.5px] underline opacity-80">
                      Open attachment
                    </a>
                  )}
                  <p className="mt-1 text-[10px] opacity-60">{timeLabel(message.created_at)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div ref={bottom} />
      </div>

      <div className="border-t border-[#2a3578]/60 p-3">
        <div className="flex items-center gap-2">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }}
            placeholder={`Message ${group.name}...`}
            className="h-11 min-w-0 flex-1 rounded-2xl border border-[#2a3578] bg-[#182253] px-4 text-[13px] text-white outline-none placeholder:text-white/35 focus:border-[#0A4FE8]"
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={!draft.trim() || sending}
            aria-label="Send message"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#0A4FE8] text-white transition hover:bg-[#083EC0] disabled:opacity-40"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
