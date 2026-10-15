"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Check, ChevronLeft, Loader2, Mail, Phone, Send, UserPlus, Video, X } from "lucide-react";
import { appAlert, appConfirm } from "@/lib/app-notify";
import { initials } from "@/lib/utils";
import { buildCMeetAutoJoinPath } from "@/lib/cmeet-links";
import { Linkified } from "@/components/chat/message-links";

/**
 * Client-to-client chat. A client starts a chat with the email the other
 * person uses on CDS Space; it opens as a request that person accepts,
 * declines or blocks, and messages only flow once it is accepted.
 */

export type PersonConversation = {
  id: string;
  status: "pending" | "accepted" | "declined" | "blocked";
  direction: "incoming" | "outgoing";
  blockedByMe: boolean;
  other: { id: string; email: string; name: string; avatar_url: string | null };
  intro: string | null;
  lastMessage: string;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
};

type PersonMessage = { id: string; body: string; createdAt: string; mine: boolean };

async function patch(id: string, action: string) {
  const response = await fetch("/api/client/chat/contacts", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, action }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) throw new Error(payload.error || "That did not work. Try again.");
  return payload;
}

export function PersonAvatar({ person, size = 44 }: { person: PersonConversation["other"]; size?: number }) {
  return (
    <span
      className="grid shrink-0 place-items-center overflow-hidden rounded-2xl bg-emerald-50 text-[12px] font-bold text-emerald-700"
      style={{ width: size, height: size }}
    >
      {person.avatar_url
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={person.avatar_url} alt="" className="h-full w-full object-cover" />
        : initials(person.name)}
    </span>
  );
}

/** "Start a chat": by the email the other person uses on CDS Space. */
export function StartChatDialog({ open, onClose, onStarted }: { open: boolean; onClose: () => void; onStarted: (id: string) => void }) {
  const [email, setEmail] = useState("");
  const [intro, setIntro] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { if (open) { setEmail(""); setIntro(""); setError(""); } }, [open]);
  if (!open) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/client/chat/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, intro }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "The chat could not be started.");
      onStarted(payload.id);
      onClose();
      if (payload.status === "pending") {
        void appAlert(payload.message || "Request sent. You can message each other once they accept.");
      }
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The chat could not be started.");
    } finally { setBusy(false); }
  };

  return (
    <div className="layer-modal fixed inset-0 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm" onClick={() => { if (!busy) onClose(); }}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Start a chat"
        onSubmit={submit}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <div>
            <h3 className="text-[15px] font-semibold text-[#0D1B39]">Start a chat</h3>
            <p className="mt-0.5 text-[11px] text-gray-400">With someone who has a CDS Space account</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg p-1.5 hover:bg-gray-50" aria-label="Close"><X className="h-4 w-4 text-gray-400" /></button>
        </div>
        <div className="space-y-4 p-5">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-medium text-gray-500">Their email address</span>
            <div className="flex items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 focus-within:border-[#0A4FE8]">
              <Mail className="h-4 w-4 text-gray-400" />
              <input
                autoFocus
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="friend@example.com"
                className="h-11 w-full bg-transparent text-[13px] outline-none"
              />
            </div>
            <span className="mt-1 block text-[10px] text-gray-400">The email they sign in to CDS Space with.</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-medium text-gray-500">A short note (optional)</span>
            <textarea
              value={intro}
              onChange={(event) => setIntro(event.target.value.slice(0, 280))}
              rows={2}
              placeholder="Hi, it's Ada from the workshop."
              className="w-full resize-none rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-[13px] outline-none focus:border-[#0A4FE8]"
            />
          </label>
          <p className="rounded-xl bg-[#0A4FE8]/[0.05] px-3 py-2.5 text-[11px] leading-4 text-[#0D1B39]">They get a chat request. You can message each other once they accept.</p>
          {error && <p className="text-[11px] font-medium text-rose-600">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-100 px-5 py-4">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-xl px-4 py-2.5 text-[13px] font-medium text-gray-500 hover:bg-gray-50">Cancel</button>
          <button type="submit" disabled={busy || !email.trim()} className="inline-flex items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 py-2.5 text-[13px] font-semibold text-white disabled:opacity-60">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Send request
          </button>
        </div>
      </form>
    </div>
  );
}

/** One conversation with another client, whatever state it is in. */
export function PersonConversationPane({ conversation, onBack, onChanged }: {
  conversation: PersonConversation;
  onBack: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [messages, setMessages] = useState<PersonMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const active = conversation.status === "accepted";

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/client/chat/contacts/${conversation.id}/messages`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (response.ok && payload.ok) setMessages(payload.messages || []);
    } finally { setLoading(false); }
  }, [conversation.id]);

  useEffect(() => {
    setLoading(true);
    setMessages([]);
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages.length]);

  const act = async (action: "accept" | "decline" | "block" | "unblock") => {
    if (action === "block" && !(await appConfirm({ title: `Block ${conversation.other.name}?`, message: "They will not be able to message you or send you chat requests. They are not told.", confirmLabel: "Block" }))) return;
    setBusy(action);
    try {
      await patch(conversation.id, action);
      await onChanged();
      if (action === "decline" || action === "unblock") onBack();
    } catch (issue) {
      await appAlert(issue instanceof Error ? issue.message : "That did not work.");
    } finally { setBusy(""); }
  };

  const send = async (text = draft) => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const response = await fetch(`/api/client/chat/contacts/${conversation.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "The message could not be sent.");
      if (text === draft) setDraft("");
      setMessages((current) => [...current, payload.message]);
      void onChanged();
    } catch (issue) {
      await appAlert(issue instanceof Error ? issue.message : "The message could not be sent.");
    } finally { setSending(false); }
  };

  /** A cMeet just for the two of you: they are invited and walk straight in. */
  const call = async (kind: "voice" | "video") => {
    setBusy(kind);
    try {
      const response = await fetch("/api/client/cmeet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `${kind === "voice" ? "Voice" : "Video"} call with ${conversation.other.name}`.slice(0, 120),
          audio_only: kind === "voice",
          invite_emails: [conversation.other.email],
          include_team: false,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "The call could not be started.");
      const link = `${window.location.origin}${payload.meeting.link}`;
      await send(`I started a ${kind === "voice" ? "voice" : "video"} call. Join here: ${link}`);
      window.open(buildCMeetAutoJoinPath(payload.meeting.link), "_blank", "noopener");
    } catch (issue) {
      await appAlert(issue instanceof Error ? issue.message : "The call could not be started.");
    } finally { setBusy(""); }
  };

  const incomingRequest = conversation.status === "pending" && conversation.direction === "incoming";

  return (
    <>
      <header className="flex min-h-[72px] shrink-0 items-center gap-2 border-b border-slate-200 bg-white/90 px-4 py-2 backdrop-blur-xl sm:gap-3 sm:px-5">
        <button onClick={onBack} className="grid h-9 w-9 place-items-center rounded-xl text-slate-500 hover:bg-slate-100 md:hidden" aria-label="Back to conversations">
          <ChevronLeft className="h-5 w-5 rtl:rotate-180" />
        </button>
        <PersonAvatar person={conversation.other} size={40} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[14px] font-bold text-[#0D1B39]">{conversation.other.name}</h2>
          <p className="truncate text-[11px] text-slate-400">{conversation.other.email}</p>
        </div>
        {active && (
          <>
            <button onClick={() => void call("voice")} disabled={Boolean(busy)} className="grid h-10 w-10 place-items-center rounded-xl text-slate-500 transition hover:bg-blue-50 hover:text-[#0A4FE8] disabled:opacity-40" title="Start a voice call" aria-label="Start a voice call">
              {busy === "voice" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Phone className="h-5 w-5" />}
            </button>
            <button onClick={() => void call("video")} disabled={Boolean(busy)} className="grid h-10 w-10 place-items-center rounded-xl text-slate-500 transition hover:bg-blue-50 hover:text-[#0A4FE8] disabled:opacity-40" title="Start a video call" aria-label="Start a video call">
              {busy === "video" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Video className="h-5 w-5" />}
            </button>
          </>
        )}
        {(active || incomingRequest) && (
          <button onClick={() => void act("block")} disabled={Boolean(busy)} className="grid h-10 w-10 place-items-center rounded-xl text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40" title="Block" aria-label={`Block ${conversation.other.name}`}>
            <Ban className="h-[18px] w-[18px]" />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        {incomingRequest ? (
          <div className="mx-auto mt-6 max-w-md rounded-2xl border border-slate-200 bg-white p-5 text-center shadow-sm">
            <div className="mx-auto w-fit"><PersonAvatar person={conversation.other} size={56} /></div>
            <p className="mt-3 text-[14px] font-semibold text-[#0D1B39]">{conversation.other.name} wants to chat with you</p>
            <p className="mt-0.5 text-[12px] text-slate-500">{conversation.other.email}</p>
            {conversation.intro && <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-[12.5px] text-slate-600">&ldquo;{conversation.intro}&rdquo;</p>}
            <div className="mt-4 flex justify-center gap-2">
              <button onClick={() => void act("decline")} disabled={Boolean(busy)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-4 text-[13px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                {busy === "decline" ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />} Decline
              </button>
              <button onClick={() => void act("accept")} disabled={Boolean(busy)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-[13px] font-semibold text-white disabled:opacity-50">
                {busy === "accept" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Accept
              </button>
            </div>
            <p className="mt-3 text-[10.5px] text-slate-400">Declining is not announced to them.</p>
          </div>
        ) : conversation.status === "pending" ? (
          <div className="mx-auto mt-10 max-w-sm text-center">
            <p className="text-[14px] font-semibold text-[#0D1B39]">Request sent</p>
            <p className="mt-1 text-[12.5px] text-slate-500">You can message {conversation.other.name} once they accept.</p>
          </div>
        ) : conversation.status === "blocked" ? (
          <div className="mx-auto mt-10 max-w-sm text-center">
            <p className="text-[14px] font-semibold text-[#0D1B39]">You blocked {conversation.other.name}</p>
            <p className="mt-1 text-[12.5px] text-slate-500">They cannot message you or send you requests.</p>
            <button onClick={() => void act("unblock")} disabled={Boolean(busy)} className="mt-4 inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-4 text-[13px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
              {busy === "unblock" && <Loader2 className="h-4 w-4 animate-spin" />} Unblock
            </button>
          </div>
        ) : loading ? (
          <div className="grid h-32 place-items-center text-slate-400"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : messages.length === 0 ? (
          <p className="mt-10 text-center text-[12.5px] text-slate-500">You are connected. Say hello to {conversation.other.name}.</p>
        ) : (
          <ol className="space-y-2">
            {messages.map((message) => (
              <li key={message.id} className={`flex ${message.mine ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-[13px] leading-5 shadow-sm ${message.mine ? "rounded-br-md bg-[#0A4FE8] text-white" : "rounded-bl-md bg-white text-[#0D1B39]"}`}>
                  <p className="whitespace-pre-wrap break-words"><Linkified text={message.body} /></p>
                  <p className={`mt-1 text-right text-[10px] ${message.mine ? "text-white/70" : "text-slate-400"}`}>
                    {new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}
        <div ref={endRef} />
      </div>

      {active && (
        <form
          onSubmit={(event) => { event.preventDefault(); void send(); }}
          className="flex shrink-0 items-end gap-2 border-t border-slate-200 bg-white px-3 py-3 sm:px-5"
        >
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }}
            rows={1}
            maxLength={4000}
            placeholder={`Message ${conversation.other.name}`}
            className="max-h-36 min-h-11 flex-1 resize-none rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-[13px] outline-none focus:border-[#0A4FE8]"
          />
          <button type="submit" disabled={sending || !draft.trim()} className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#0A4FE8] text-white disabled:opacity-50" aria-label="Send">
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </form>
      )}
    </>
  );
}
