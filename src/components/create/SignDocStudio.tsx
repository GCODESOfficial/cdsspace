"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, BadgeCheck, CalendarDays, Check, Copy, Download, Eraser, FileSignature, Loader2,
  PenLine, Plus, Stamp, Trash2, Type, Upload, UserPlus, X,
} from "lucide-react";
import { UniversalShareButton } from "@/components/share/UniversalShareButton";
import { SignaturePad, SignPage, useRenderedPages, type CanvasMark } from "@/components/create/SignDocCanvas";
import { appAlert, appConfirm, appPrompt } from "@/lib/app-notify";

/**
 * Sign a Doc.
 *
 * Upload the document somebody sent you, put your signature and your stamp
 * where they belong, ask anyone else who has to sign, and send back a proper
 * PDF rather than a photograph of a print-out.
 *
 * Everything is saved as it is done. A dragged signature is written back when
 * the drag ends, so closing the tab halfway through loses nothing and reopening
 * continues the same document rather than starting a second one.
 */

type Placement = CanvasMark & { participantId: string | null };

type Participant = {
  id: string;
  role: "owner" | "invitee";
  name: string | null;
  email: string | null;
  status: "pending" | "opened" | "signed" | "declined";
  signUrl: string | null;
  signedAt: string | null;
  declinedReason: string | null;
};

type SignDocument = {
  id: string;
  title: string;
  sourceKind: "pdf" | "image";
  sourceName: string | null;
  pageCount: number;
  status: "draft" | "awaiting_signatures" | "completed" | "archived";
  sourceUrl: string;
  signedUrl: string | null;
  signedAt: string | null;
  shareUrl: string | null;
  participants: Participant[];
  placements: Placement[];
  updatedAt: string;
};

type Summary = {
  id: string;
  title: string;
  sourceKind: "pdf" | "image";
  pageCount: number;
  status: SignDocument["status"];
  signedAt: string | null;
  invitedCount: number;
  signedCount: number;
  updatedAt: string;
};

type SavedSignature = { id: string; name: string; assetUrl: string };

const STATUS_LABEL: Record<SignDocument["status"], string> = {
  draft: "Draft",
  awaiting_signatures: "Waiting on signatures",
  completed: "Signed",
  archived: "Archived",
};

const SIGNER_TONE: Record<Participant["status"], string> = {
  pending: "bg-slate-100 text-slate-600",
  opened: "bg-amber-50 text-amber-700",
  signed: "bg-emerald-50 text-emerald-700",
  declined: "bg-rose-50 text-rose-700",
};

async function call(body: Record<string, unknown>) {
  const response = await fetch("/api/create/sign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "That did not work. Try again.");
  return payload;
}

async function send(form: FormData) {
  const response = await fetch("/api/create/sign", { method: "POST", body: form });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || "The file could not be uploaded.");
  return payload;
}

export function SignDocStudio({ onBack }: { onBack: () => void }) {
  const [documents, setDocuments] = useState<Summary[]>([]);
  const [active, setActive] = useState<SignDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [selected, setSelected] = useState<string | null>(null);
  const [savedSignatures, setSavedSignatures] = useState<SavedSignature[]>([]);
  const [drawOpen, setDrawOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invite, setInvite] = useState({ name: "", email: "", message: "" });

  const sourceInput = useRef<HTMLInputElement>(null);
  const signatureInput = useRef<HTMLInputElement>(null);
  const stampInput = useRef<HTMLInputElement>(null);
  const pending = useRef(new Map<string, { x: number; y: number; width: number; page: number; height: number | null; rotation: number }>());
  const saveTimer = useRef<number | null>(null);

  const { pages, loading: rendering, error: renderError } = useRenderedPages({
    url: active?.sourceUrl || null,
    sourceKind: active?.sourceKind || "pdf",
  });

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/create/sign", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (response.ok) setDocuments(payload.documents || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadList(); }, [loadList]);

  // The signatures already saved in Create. Somebody who signed a letterhead
  // last week should not have to find that file again to sign a contract.
  useEffect(() => {
    void (async () => {
      const response = await fetch("/api/create/signatures", { cache: "no-store" }).catch(() => null);
      const payload = await response?.json().catch(() => ({}));
      if (response?.ok) setSavedSignatures(payload.signatures || []);
    })();
  }, []);

  const open = useCallback(async (id: string) => {
    setBusy(`open:${id}`);
    try {
      const response = await fetch(`/api/create/sign?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "That document could not be opened.");
      setActive(payload.document);
      setSelected(null);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That document could not be opened.");
    } finally {
      setBusy(null);
    }
  }, []);

  const upload = async (file: File) => {
    setBusy("upload");
    try {
      const form = new FormData();
      form.set("action", "create");
      form.set("file", file);
      const payload = await send(form);
      setActive(payload.document);
      await loadList();
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The document could not be uploaded.");
    } finally {
      setBusy(null);
    }
  };

  /**
   * Writes back the marks that moved.
   *
   * Debounced rather than sent on every pointer move, and keyed by placement
   * so repeating it changes nothing: the same drag saved twice leaves one
   * signature in one place.
   */
  const flush = useCallback(async () => {
    if (!active || pending.current.size === 0) return;
    const placements = Array.from(pending.current.entries()).map(([id, value]) => ({ id, ...value }));
    pending.current.clear();
    setSaveState("saving");
    try {
      const payload = await call({ action: "place", id: active.id, placements });
      if (payload.document) setActive(payload.document);
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }, [active]);

  useEffect(() => () => { if (saveTimer.current) window.clearTimeout(saveTimer.current); }, []);

  const queueSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void flush(); }, 700);
  }, [flush]);

  const moveMark = (id: string, next: { x: number; y: number; width?: number }) => {
    setActive((current) => {
      if (!current) return current;
      return {
        ...current,
        placements: current.placements.map((placement) => (
          placement.id === id
            ? { ...placement, x: next.x, y: next.y, width: next.width ?? placement.width }
            : placement
        )),
      };
    });
  };

  const commitMark = (id: string) => {
    const placement = active?.placements.find((entry) => entry.id === id);
    if (!placement) return;
    pending.current.set(id, {
      x: placement.x, y: placement.y, width: placement.width,
      page: placement.page, height: placement.height, rotation: placement.rotation,
    });
    queueSave();
  };

  const addMark = async (file: Blob, kind: "signature" | "stamp", name = "signature.png") => {
    if (!active) return;
    setBusy(`mark:${kind}`);
    try {
      const form = new FormData();
      form.set("action", "mark");
      form.set("id", active.id);
      form.set("kind", kind);
      form.set("file", file, name);
      form.set("page", String(currentPage));
      const payload = await send(form);
      setActive(payload.document);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That image could not be added.");
    } finally {
      setBusy(null);
    }
  };

  const applySavedSignature = async (signature: SavedSignature) => {
    setBusy(`saved:${signature.id}`);
    try {
      const response = await fetch(signature.assetUrl, { cache: "no-store" });
      if (!response.ok) throw new Error("That saved signature could not be read.");
      await addMark(await response.blob(), "signature", `${signature.name}.png`);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That saved signature could not be used.");
    } finally {
      setBusy(null);
    }
  };

  const act = async (body: Record<string, unknown>, label: string) => {
    if (!active) return;
    setBusy(label);
    try {
      const payload = await call({ ...body, id: active.id });
      if (payload.document) setActive(payload.document);
      else { setActive(null); await loadList(); }
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  };

  /** A copy of the selected mark, on this page or another, which becomes the selection. */
  const duplicateMark = async (placementId: string, page?: number) => {
    if (!active) return;
    await flush();
    setBusy("duplicate");
    try {
      const payload = await call({ action: "duplicate_placement", id: active.id, placementId, page: page ?? null });
      if (payload.document) setActive(payload.document);
      if (page) setCurrentPage(page);
      if (payload.placementId) setSelected(String(payload.placementId));
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That mark could not be copied.");
    } finally {
      setBusy(null);
    }
  };

  const removeMark = (placementId: string) => {
    void act({ action: "remove_placement", placementId }, "remove");
    setSelected(null);
  };

  const finish = async () => {
    const waiting = active?.participants.filter((participant) => participant.role === "invitee" && participant.status !== "signed") || [];
    if (waiting.length > 0) {
      const names = waiting.map((participant) => participant.name || participant.email).join(", ");
      const go = await appConfirm(`${names} ${waiting.length === 1 ? "has" : "have"} not signed yet. Finish the document without ${waiting.length === 1 ? "that signature" : "those signatures"}?`);
      if (!go) return;
    }
    await flush();
    await act({ action: "finalise" }, "finalise");
  };

  const [pageByDocument, setPageByDocument] = useState<{ id: string; page: number } | null>(null);
  const currentPage = pageByDocument && pageByDocument.id === active?.id ? pageByDocument.page : 1;
  const setCurrentPage = (page: number) => { if (active) setPageByDocument({ id: active.id, page }); };

  // The owner's own signatures and initials: what "Clear all signatures" removes.
  const ownSignatureCount = (active?.placements || [])
    .filter((placement) => !placement.participantId && (placement.kind === "signature" || placement.kind === "initials")).length;

  const marks = useMemo<CanvasMark[]>(() => (active?.placements || []).map((placement) => ({
    ...placement,
    label: placement.isPlaceholder
      ? `${active?.participants.find((participant) => participant.id === placement.participantId)?.name
        || active?.participants.find((participant) => participant.id === placement.participantId)?.email
        || "Invited signer"} signs here`
      : null,
  })), [active]);

  if (!active) {
    return (
      <div>
        <button onClick={onBack} className="mb-4 inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#0A4FE8]">
          <ArrowLeft className="h-4 w-4" /> All tools
        </button>

        <div className="rounded-[24px] border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-[#07133B]">Sign a Doc</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            Upload a PDF or a picture of a document, place your signature and stamp where they belong, invite anyone else who has to sign, and download a proper signed PDF.
          </p>

          <input
            ref={sourceInput}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void upload(file);
            }}
          />
          <button
            onClick={() => sourceInput.current?.click()}
            disabled={busy === "upload"}
            className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white hover:bg-[#083EC0] disabled:opacity-60"
          >
            {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Upload a document
          </button>
        </div>

        <div className="mt-5 rounded-[24px] border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="font-semibold text-[#07133B]">Your documents</h2>
          {loading ? (
            <div className="grid h-28 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
          ) : documents.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Nothing here yet. Upload a document to sign it.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100">
              {documents.map((document) => (
                <li key={document.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <button onClick={() => void open(document.id)} className="min-w-0 flex-1 text-left">
                    <p className="truncate text-sm font-semibold text-[#07133B]">{document.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {STATUS_LABEL[document.status]} · {document.pageCount} {document.pageCount === 1 ? "page" : "pages"}
                      {document.invitedCount > 0 ? ` · ${document.signedCount} of ${document.invitedCount} signed` : ""}
                    </p>
                  </button>
                  <div className="flex shrink-0 items-center gap-2">
                    {busy === `open:${document.id}` && <Loader2 className="h-4 w-4 animate-spin text-[#0A4FE8]" />}
                    <button
                      onClick={async () => {
                        if (!(await appConfirm(`Delete ${document.title}? The signed copy goes with it.`))) return;
                        await call({ action: "delete", id: document.id }).catch(() => undefined);
                        await loadList();
                      }}
                      aria-label={`Delete ${document.title}`}
                      className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:border-rose-200 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  const page = pages.find((entry) => entry.page === currentPage) || pages[0];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button
          onClick={async () => { await flush(); setActive(null); void loadList(); }}
          className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#0A4FE8]"
        >
          <ArrowLeft className="h-4 w-4" /> All documents
        </button>
        <span className="text-xs text-slate-500">
          {saveState === "saving" ? "Saving..." : saveState === "saved" ? "Saved" : saveState === "error" ? "Not saved, trying again on the next move" : ""}
        </span>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="rounded-[24px] border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <input
              value={active.title}
              onChange={(event) => setActive({ ...active, title: event.target.value })}
              onBlur={(event) => void act({ action: "rename", title: event.target.value }, "rename")}
              aria-label="Document name"
              className="min-w-0 flex-1 rounded-lg border border-transparent px-2 py-1 text-sm font-semibold text-[#07133B] hover:border-slate-200 focus:border-[#0A4FE8] focus:outline-none"
            />
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">{STATUS_LABEL[active.status]}</span>
          </div>

          {renderError ? (
            <p className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{renderError}</p>
          ) : !page ? (
            <div className="grid h-72 place-items-center rounded-xl border border-slate-200">
              <span className="inline-flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Opening the document</span>
            </div>
          ) : (
            <SignPage
              page={page}
              marks={marks}
              selectedId={selected}
              onSelect={setSelected}
              onChange={moveMark}
              onCommit={commitMark}
              onDuplicate={(id) => void duplicateMark(id)}
              onRemove={removeMark}
            />
          )}

          {active.pageCount > 1 && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
              {Array.from({ length: active.pageCount }, (_, index) => index + 1).map((number) => (
                <button
                  key={number}
                  onClick={() => setCurrentPage(number)}
                  aria-pressed={number === currentPage}
                  className={`h-8 min-w-8 rounded-lg px-2 text-xs font-semibold ${
                    number === currentPage ? "bg-[#0A4FE8] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {number}
                </button>
              ))}
              {rendering && <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin text-slate-400" />}
            </div>
          )}

          {selected && (
            <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-600">Drag to move. Pull the blue handle to resize.</p>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  onClick={() => void duplicateMark(selected)}
                  disabled={busy === "duplicate"}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
                >
                  {busy === "duplicate" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />} Duplicate
                </button>
                {active.pageCount > 1 && (
                  <select
                    value=""
                    onChange={(event) => { const target = Number(event.target.value); if (target) void duplicateMark(selected, target); }}
                    disabled={busy === "duplicate"}
                    aria-label="Copy to another page"
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-[12px] font-semibold text-slate-600"
                  >
                    <option value="">Copy to page</option>
                    {Array.from({ length: active.pageCount }, (_, index) => index + 1).map((number) => (
                      <option key={number} value={number}>Page {number}</option>
                    ))}
                  </select>
                )}
                <button
                  onClick={() => removeMark(selected)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-600 hover:border-rose-200 hover:text-rose-600"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <section className="rounded-[20px] border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-semibold text-[#07133B]">Add to page {currentPage}</h3>

            <input ref={signatureInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void addMark(file, "signature", file.name); }} />
            <input ref={stampInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void addMark(file, "stamp", file.name); }} />

            <div className="mt-3 grid grid-cols-2 gap-2">
              <RailButton icon={Upload} label="Upload signature" busy={busy === "mark:signature"} onClick={() => signatureInput.current?.click()} />
              <RailButton icon={PenLine} label="Draw signature" onClick={() => setDrawOpen((value) => !value)} />
              <RailButton icon={Stamp} label="Upload stamp" busy={busy === "mark:stamp"} onClick={() => stampInput.current?.click()} />
              <RailButton icon={CalendarDays} label="Add date" busy={busy === "date"} onClick={() => void act({ action: "add_text", kind: "date", page: currentPage }, "date")} />
              <RailButton
                icon={Type}
                label="Add text"
                busy={busy === "text"}
                onClick={async () => {
                  const value = await appPrompt({ title: "Add text", message: "What should it say?" });
                  if (value?.trim()) await act({ action: "add_text", kind: "text", value: value.trim(), page: currentPage }, "text");
                }}
              />
              <RailButton icon={UserPlus} label="Invite a signer" onClick={() => setInviteOpen(true)} />
            </div>

            {ownSignatureCount > 0 && (
              <button
                onClick={async () => {
                  const go = await appConfirm(`Remove ${ownSignatureCount === 1 ? "the signature" : `all ${ownSignatureCount} signatures`} you added to this document? Stamps, text and your signers' signatures stay.`);
                  if (!go) return;
                  await flush();
                  setSelected(null);
                  await act({ action: "clear_signatures" }, "clear");
                }}
                disabled={busy === "clear"}
                className="mt-2 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 text-[12.5px] font-semibold text-slate-600 hover:border-rose-200 hover:text-rose-600 disabled:opacity-50"
              >
                {busy === "clear" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eraser className="h-4 w-4" />}
                Clear all signatures ({ownSignatureCount})
              </button>
            )}

            {drawOpen && (
              <div className="mt-3">
                <SignaturePad onReady={(blob) => { setDrawOpen(false); void addMark(blob, "signature", "drawn-signature.png"); }} />
              </div>
            )}

            {savedSignatures.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <p className="text-xs font-semibold text-slate-600">Saved signatures</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {savedSignatures.map((signature) => (
                    <button
                      key={signature.id}
                      onClick={() => void applySavedSignature(signature)}
                      disabled={busy === `saved:${signature.id}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
                    >
                      {busy === `saved:${signature.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSignature className="h-3.5 w-3.5" />}
                      {signature.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="rounded-[20px] border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-semibold text-[#07133B]">Signers</h3>
            <ul className="mt-2 space-y-2">
              {active.participants.filter((participant) => participant.role === "invitee").map((participant) => (
                <li key={participant.id} className="rounded-xl border border-slate-100 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-[13px] font-semibold text-[#07133B]">{participant.name || participant.email}</p>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${SIGNER_TONE[participant.status]}`}>
                      {participant.status === "pending" ? "Invited" : participant.status === "opened" ? "Opened" : participant.status === "signed" ? "Signed" : "Declined"}
                    </span>
                  </div>
                  {participant.declinedReason && <p className="mt-1 text-[11.5px] text-rose-600">{participant.declinedReason}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {participant.signUrl && participant.status !== "signed" && (
                      <UniversalShareButton
                        title={`Signature request: ${active.title}`}
                        text={`Please sign ${active.title}.`}
                        url={participant.signUrl}
                        label="Send link"
                        className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-600"
                      />
                    )}
                    {participant.status !== "signed" && (
                      <button
                        onClick={() => void act({ action: "revoke_invite", participantId: participant.id }, "revoke")}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-500 hover:border-rose-200 hover:text-rose-600"
                      >
                        <X className="h-3 w-3" /> Cancel
                      </button>
                    )}
                  </div>
                </li>
              ))}
              {active.participants.filter((participant) => participant.role === "invitee").length === 0 && (
                <li className="text-xs text-slate-500">Only you. Invite someone if the document needs another signature.</li>
              )}
            </ul>
          </section>

          <section className="rounded-[20px] border border-slate-200 bg-white p-4 shadow-sm">
            <button
              onClick={() => void finish()}
              disabled={busy === "finalise"}
              className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#083EC0] disabled:opacity-60"
            >
              {busy === "finalise" ? <Loader2 className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />}
              {active.signedUrl ? "Rebuild the signed PDF" : "Finish and build the signed PDF"}
            </button>

            {active.signedUrl && (
              <div className="mt-3 space-y-2">
                <a
                  href={`${active.signedUrl}&download=1`}
                  className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8]"
                >
                  <Download className="h-4 w-4" /> Download signed PDF
                </a>
                {active.shareUrl ? (
                  <UniversalShareButton
                    title={active.title}
                    text={`${active.title}, signed.`}
                    url={active.shareUrl}
                    label="Share the signed document"
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700"
                  />
                ) : (
                  <button
                    onClick={() => void act({ action: "share", enabled: true }, "share")}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8]"
                  >
                    <Check className="h-4 w-4" /> Create a share link
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {inviteOpen && (
        <div className="layer-modal fixed inset-0 grid place-items-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-[20px] bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-[#07133B]">Invite someone to sign</h3>
              <button onClick={() => setInviteOpen(false)} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              They get a private link to this document alone, with a marked place to sign on page {currentPage}. You will see when they open it.
            </p>
            <div className="mt-4 space-y-3">
              <Field label="Their name" value={invite.name} onChange={(value) => setInvite({ ...invite, name: value })} />
              <Field label="Their email" value={invite.email} onChange={(value) => setInvite({ ...invite, email: value })} type="email" />
              <label className="block">
                <span className="text-xs font-semibold text-slate-600">A short note (optional)</span>
                <textarea
                  value={invite.message}
                  onChange={(event) => setInvite({ ...invite, message: event.target.value })}
                  rows={3}
                  className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0A4FE8]"
                />
              </label>
            </div>
            <button
              onClick={async () => {
                await act({ action: "invite", ...invite, page: currentPage }, "invite");
                setInvite({ name: "", email: "", message: "" });
                setInviteOpen(false);
              }}
              disabled={busy === "invite" || !invite.email.trim()}
              className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy === "invite" ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Send the request
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function RailButton({ icon: Icon, label, onClick, busy }: {
  icon: typeof Upload; label: string; onClick: () => void; busy?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-[12.5px] font-semibold text-slate-700 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />} {label}
    </button>
  );
}

function Field({ label, value, onChange, type = "text" }: {
  label: string; value: string; onChange: (value: string) => void; type?: string;
}) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-slate-600">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
      />
    </label>
  );
}
