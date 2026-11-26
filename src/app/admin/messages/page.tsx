"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { MessageSquare, Users } from "lucide-react";
import { AdminChatPanel } from "@/components/chat/admin-chat-panel";

/**
 * Every conversation, reachable from one page.
 *
 * Client conversations and client groups are managed on the client board;
 * team threads are managed on the team board. They stay separate because the
 * controls differ: a client group adds clients, a team thread adds staff. What
 * should not differ is where you start from, so both open from here rather
 * than from two places in the menu.
 */
const TeamChatPanel = dynamic(
  () => import("@/components/chat/team-chat-panel").then((module) => module.TeamChatPanel),
  {
    ssr: false,
    loading: () => (
      <div className="grid h-full place-items-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-blue-200 border-t-[#0A4FE8]" />
      </div>
    ),
  },
);

export default function AdminMessagesPage() {
  const [surface, setSurface] = useState<"clients" | "team">("clients");

  return (
    <div className="mx-auto flex h-[calc(100dvh-64px)] w-full min-w-0 max-w-[1480px] flex-col p-3 sm:p-4 md:p-6 lg:h-screen lg:p-8">
      <div className="mb-3 flex gap-1.5 overflow-x-auto">
        <button
          type="button"
          onClick={() => setSurface("clients")}
          aria-pressed={surface === "clients"}
          className={`inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[12px] font-semibold transition sm:h-9 ${
            surface === "clients" ? "bg-[#0A4FE8] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" /> Client chat
        </button>
        <button
          type="button"
          onClick={() => setSurface("team")}
          aria-pressed={surface === "team"}
          className={`inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[12px] font-semibold transition sm:h-9 ${
            surface === "team" ? "bg-[#0A4FE8] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
          }`}
        >
          <Users className="h-3.5 w-3.5" /> Team chat
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm">
        {/* Both stay mounted so switching back does not reload a conversation
            or lose a half-typed message. */}
        <div className={surface === "clients" ? "h-full" : "hidden"}>
          <AdminChatPanel />
        </div>
        <div className={surface === "team" ? "h-full" : "hidden"}>
          <TeamChatPanel />
        </div>
      </div>
    </div>
  );
}
