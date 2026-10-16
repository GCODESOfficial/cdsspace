"use client";

import { useState } from "react";
import { Archive, Loader2, MessageSquare, Pencil, Trash2, UserPlus, Users, X } from "lucide-react";
import { appAlert, appConfirm } from "@/lib/app-notify";

/**
 * Client groups in the super admin's client chat: a row per group in the
 * Conversations list, and a window to rename it, change who is in it, or
 * archive it. The conversation itself opens in the full chat (/admin/chat),
 * which carries messages, attachments and calls for group threads.
 */

export type AdminClientGroup = {
  id: string;
  name: string;
  description: string | null;
  clients: Array<{ id: string; email: string; name: string; avatar_url: string | null }>;
  lastMessage: string;
  lastMessageAt: string | null;
  createdAt: string;
};

export async function clientGroupsRequest(method: "GET" | "POST" | "PATCH" | "DELETE", body?: Record<string, unknown>) {
  const response = await fetch("/api/admin/client-groups", {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) throw new Error(payload.error || "That did not work. Try again.");
  return payload as { ok: true; id?: string; groups: AdminClientGroup[] };
}

export function ClientGroupRow({ group, timeLabel, active = false, onOpen, onManage }: {
  group: AdminClientGroup;
  timeLabel: string;
  /** True while this group is the conversation on screen. */
  active?: boolean;
  /** Opens the group here. It used to be a link to the team board, which is a
   *  different board with different controls for a client conversation. */
  onOpen: () => void;
  onManage: () => void;
}) {
  return (
    <div className={`flex items-center gap-2 border-b border-[#2a3578]/50 px-5 py-4 transition-colors ${active ? "bg-[#222d6b]" : "hover:bg-[#222d6b]"}`}>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-start">
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between">
            <span className="truncate text-sm font-medium text-white">{group.name}</span>
            <span className="ms-2 shrink-0 text-xs text-gray-400">{timeLabel}</span>
          </div>
          <div className="mt-1 flex items-center gap-1.5">
            <span className="shrink-0 rounded-md bg-[#2a3578] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#9fcaff]">Group · {group.clients.length}</span>
            <span className="truncate text-xs text-gray-400">{group.lastMessage}</span>
          </div>
        </div>
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#2a3578] text-[#5BA8FF]"><Users className="h-5 w-5" /></div>
      </button>
      <button type="button" onClick={onManage} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-white/40 hover:bg-white/10 hover:text-white" title="Manage group" aria-label={`Manage ${group.name}`}>
        <Pencil className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function ManageClientGroupDialog({ group, onClose, onChanged, onAddClients, onOpenChat }: {
  group: AdminClientGroup;
  onClose: () => void;
  onChanged: (groups: AdminClientGroup[]) => void;
  onAddClients: () => void;
  /** Opens the group on the board the dialog was opened from. */
  onOpenChat?: () => void;
}) {
  const [name, setName] = useState(group.name);
  const [busy, setBusy] = useState("");

  const run = async (key: string, method: "PATCH" | "DELETE", body: Record<string, unknown>) => {
    setBusy(key);
    try {
      const payload = await clientGroupsRequest(method, body);
      onChanged(payload.groups);
      return true;
    } catch (issue) {
      await appAlert(issue instanceof Error ? issue.message : "That did not work.");
      return false;
    } finally { setBusy(""); }
  };

  const rename = async () => { if (name.trim() && name.trim() !== group.name) await run("rename", "PATCH", { id: group.id, name: name.trim() }); };
  const remove = async (client: AdminClientGroup["clients"][number]) => {
    if (!(await appConfirm({ title: `Remove ${client.name}?`, message: `They leave ${group.name} and stop seeing its messages.`, confirmLabel: "Remove" }))) return;
    await run(`remove:${client.id}`, "PATCH", { id: group.id, removeClientIds: [client.id] });
  };
  const archive = async () => {
    if (!(await appConfirm({ title: `Archive ${group.name}?`, message: "It leaves everyone's chat list. The conversation is kept.", confirmLabel: "Archive" }))) return;
    if (await run("archive", "DELETE", { id: group.id })) onClose();
  };

  return (
    <div className="layer-modal-top fixed inset-0 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm" onClick={() => { if (!busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={`Manage ${group.name}`} className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-[#2a3578] bg-[#0F1740] text-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-[#2a3578] px-5 py-4">
          <div className="grid h-10 w-10 place-items-center rounded-2xl bg-[#0A4FE8]"><Users className="h-4 w-4" /></div>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[15px] font-bold">Manage group</h3>
            <p className="text-[11px] text-white/50">{group.clients.length} {group.clients.length === 1 ? "client" : "clients"}</p>
          </div>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-xl text-white/60 hover:bg-white/10 hover:text-white" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-4 overflow-y-auto p-5">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-white/60">Group name</span>
            <div className="flex gap-2">
              <input value={name} onChange={(event) => setName(event.target.value.slice(0, 80))} className="h-11 min-w-0 flex-1 rounded-2xl border border-[#2a3578] bg-[#1A2255] px-4 text-[13px] text-white outline-none focus:border-[#5BA8FF]" />
              <button type="button" onClick={() => void rename()} disabled={Boolean(busy) || !name.trim() || name.trim() === group.name} className="inline-flex h-11 items-center gap-1.5 rounded-2xl bg-[#0A4FE8] px-4 text-[12px] font-semibold disabled:opacity-40">
                {busy === "rename" && <Loader2 className="h-4 w-4 animate-spin" />} Save
              </button>
            </div>
          </label>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-white/60">Clients in this group</span>
              <button type="button" onClick={onAddClients} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#5BA8FF] hover:text-white"><UserPlus className="h-3.5 w-3.5" /> Add clients</button>
            </div>
            <ul className="space-y-1.5">
              {group.clients.map((client) => (
                <li key={client.id} className="flex items-center gap-3 rounded-2xl bg-[#1A2255] px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold">{client.name}</p>
                    <p className="truncate text-[11px] text-white/45">{client.email}</p>
                  </div>
                  <button type="button" onClick={() => void remove(client)} disabled={Boolean(busy)} className="grid h-8 w-8 place-items-center rounded-lg text-white/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40" aria-label={`Remove ${client.name}`}>
                    {busy === `remove:${client.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-[#2a3578] px-5 py-4">
          <button type="button" onClick={() => void archive()} disabled={Boolean(busy)} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-white/50 hover:text-rose-300">
            {busy === "archive" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />} Archive group
          </button>
          <button
            type="button"
            onClick={() => { onOpenChat?.(); onClose(); }}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-[12px] font-semibold"
          >
            <MessageSquare className="h-4 w-4" /> Open chat
          </button>
        </div>
      </div>
    </div>
  );
}
