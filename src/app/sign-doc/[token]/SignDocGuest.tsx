"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Check, Copy, Loader2, PenLine, Upload, X } from "lucide-react";
import { SignaturePad, SignPage, useRenderedPages, type CanvasMark } from "@/components/create/SignDocCanvas";
import { appAlert } from "@/lib/app-notify";

/**
 * Signing a document you were sent.
 *
 * The person here has no account and will likely never have one. They were
 * sent a link, they have one job, and the page does that job and nothing else:
 * read the document, see where they are expected to sign, sign, done. No
 * account, no download of other people's files, and nothing to configure.
 */

type GuestPlacement = CanvasMark & { mine: boolean };

type GuestView = {
  document: {
    title: string;
    sourceKind: "pdf" | "image";
    pageCount: number;
    sourceUrl: string;
    requestedBy: string;
    message: string | null;
  };
  signer: { name: string | null; status: "pending" | "opened" | "signed" | "declined" };
  placements: GuestPlacement[];
};

export function SignDocGuest({ token }: { token: string }) {
  const [view, setView] = useState<GuestView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draw, setDraw] = useState(false);
  const [name, setName] = useState("");
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    const response = await fetch(`/api/sign-doc/${encodeURIComponent(token)}`, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { setError(payload.error || "This signing link is no longer valid."); return; }
    setView(payload);
    setName((current) => current || payload.signer?.name || "");
    const mine = (payload.placements || []).find((placement: GuestPlacement) => placement.mine);
    if (mine) setPage(mine.page);
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const { pages, error: renderError } = useRenderedPages({
    url: view?.document.sourceUrl || null,
    sourceKind: view?.document.sourceKind || "pdf",
  });

  const marks: CanvasMark[] = (view?.placements || []).map((placement) => ({
    ...placement,
    // Somebody else's signature is part of the document to this reader, not
    // something they may move.
    editable: placement.mine,
    label: placement.mine ? "Your signature goes here" : null,
  }));

  const myMarks = (view?.placements || []).filter((placement) => placement.mine);
  const mine = myMarks[0];
  // Signed in every spot that is theirs, so the last step can be offered.
  const placed = myMarks.length > 0 && myMarks.every((placement) => Boolean(placement.assetUrl));

  const sign = async (file: Blob, fileName: string) => {
    setBusy("sign");
    try {
      const form = new FormData();
      form.set("file", file, fileName);
      form.set("name", name);
      // Spots that are already theirs keep their positions; otherwise the
      // signature starts on the page they are looking at.
      if (!mine) form.set("page", String(page));
      const response = await fetch(`/api/sign-doc/${encodeURIComponent(token)}`, { method: "POST", body: form });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Your signature could not be saved.");
      await load();
    } catch (signError) {
      await appAlert(signError instanceof Error ? signError.message : "Your signature could not be saved.");
    } finally {
      setBusy(null);
      setDraw(false);
    }
  };

  const moveMine = (id: string, next: { x: number; y: number; width?: number }) => {
    setView((current) => current && ({
      ...current,
      placements: current.placements.map((placement) => (
        placement.id === id ? { ...placement, x: next.x, y: next.y, width: next.width ?? placement.width } : placement
      )),
    }));
  };

  const postAction = async (body: Record<string, unknown>) => {
    const response = await fetch(`/api/sign-doc/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "That did not work. Try again.");
    return payload;
  };

  /** A copy of their signature, beside the original or on another page. */
  const duplicateMine = async (id: string, target?: number) => {
    setBusy("duplicate");
    try {
      const payload = await postAction({ action: "duplicate", placementId: id, page: target ?? null });
      await load();
      if (target) setPage(target);
      if (payload.placementId) setSelected(String(payload.placementId));
    } catch (copyError) {
      await appAlert(copyError instanceof Error ? copyError.message : "Your signature could not be copied.");
    } finally {
      setBusy(null);
    }
  };

  /**
   * Taking a signature off the page.
   *
   * With more than one, the extra spot goes entirely. With only one left the
   * sender's spot has to stay, so the image is cleared instead and they can
   * sign again rather than being stuck with a signature they did not want.
   */
  const removeMine = async (id: string) => {
    const lastOne = myMarks.length < 2;
    try {
      await postAction({ action: lastOne ? "clear" : "remove", placementId: id });
      setSelected(null);
      await load();
    } catch (removeError) {
      await appAlert(removeError instanceof Error ? removeError.message : "That signature could not be removed.");
    }
  };

  const finishSigning = async () => {
    setBusy("finish");
    try {
      await postAction({ action: "finish", name });
      await load();
    } catch (finishError) {
      await appAlert(finishError instanceof Error ? finishError.message : "The document could not be signed.");
    } finally {
      setBusy(null);
    }
  };

  const commitMine = async (id: string) => {
    const placement = view?.placements.find((entry) => entry.id === id);
    if (!placement) return;
    await fetch(`/api/sign-doc/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "place", placementId: id, page: placement.page, x: placement.x, y: placement.y, width: placement.width }),
    }).catch(() => undefined);
  };

  if (error) {
    return (
      <main className="grid min-h-dvh place-items-center bg-slate-50 p-6">
        <div className="max-w-md rounded-[20px] border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="font-semibold text-[#07133B]">This link is no longer valid</h1>
          <p className="mt-2 text-sm text-slate-500">{error}</p>
        </div>
      </main>
    );
  }

  if (!view) {
    return <main className="grid min-h-dvh place-items-center bg-slate-50"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></main>;
  }

  const done = view.signer.status === "signed";
  const declined = view.signer.status === "declined";
  const current = pages.find((entry) => entry.page === page) || pages[0];

  return (
    <main className="min-h-dvh bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-5xl">
        <header className="rounded-[20px] border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-semibold text-[#0A4FE8]">Signature request</p>
          <h1 className="mt-1 text-lg font-bold text-[#07133B]">{view.document.title}</h1>
          <p className="mt-1 text-sm text-slate-500">{view.document.requestedBy} has asked you to sign this document.</p>
          {view.document.message && (
            <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">{view.document.message}</p>
          )}
        </header>

        {done && (
          <p className="mt-4 inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">
            <BadgeCheck className="h-4 w-4" /> Signed and sent back. You can close this page.
          </p>
        )}
        {declined && (
          <p className="mt-4 inline-flex items-center gap-2 rounded-xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">
            <X className="h-4 w-4" /> You declined to sign this document.
          </p>
        )}

        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="rounded-[20px] border border-slate-200 bg-white p-4 shadow-sm">
            {renderError ? (
              <p className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{renderError}</p>
            ) : !current ? (
              <div className="grid h-72 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
            ) : (
              <SignPage
                page={current}
                marks={marks}
                selectedId={selected}
                onSelect={setSelected}
                onChange={moveMine}
                onCommit={(id) => void commitMine(id)}
                onDuplicate={done || declined ? undefined : (id) => void duplicateMine(id)}
                onRemove={done || declined ? undefined : (id) => void removeMine(id)}
                removeLabel={myMarks.length < 2 ? "Clear" : "Delete"}
              />
            )}
            {view.document.pageCount > 1 && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                {Array.from({ length: view.document.pageCount }, (_, index) => index + 1).map((number) => (
                  <button
                    key={number}
                    onClick={() => setPage(number)}
                    aria-pressed={number === page}
                    className={`h-8 min-w-8 rounded-lg px-2 text-xs font-semibold ${number === page ? "bg-[#0A4FE8] text-white" : "bg-slate-100 text-slate-600"}`}
                  >
                    {number}
                  </button>
                ))}
              </div>
            )}
          </div>

          {!done && !declined && (
            <div className="space-y-4">
              <section className="rounded-[20px] border border-slate-200 bg-white p-4 shadow-sm">
                <label className="block">
                  <span className="text-xs font-semibold text-slate-600">Your name</span>
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className="mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
                  />
                </label>

                <p className="mt-4 text-xs font-semibold text-slate-600">Your signature</p>
                <div className="mt-2 space-y-2">
                  <button
                    onClick={() => setDraw((value) => !value)}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8]"
                  >
                    <PenLine className="h-4 w-4" /> Draw it
                  </button>
                  <label className="inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8]">
                    <Upload className="h-4 w-4" /> Upload an image
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void sign(file, file.name);
                      }}
                    />
                  </label>
                </div>

                {draw && (
                  <div className="mt-3">
                    <SignaturePad onReady={(blob) => void sign(blob, "signature.png")} />
                  </div>
                )}

                {busy === "sign" && (
                  <p className="mt-3 inline-flex items-center gap-2 text-sm text-[#0A4FE8]"><Loader2 className="h-4 w-4 animate-spin" /> Saving your signature</p>
                )}

                <p className="mt-3 text-[11.5px] text-slate-500">
                  Drag your signature to where it belongs. Tap it to duplicate it for another spot. Nothing is sent back until you finish.
                </p>

                {placed && selected && myMarks.some((placement) => placement.id === selected) && view.document.pageCount > 1 && (
                  <select
                    value=""
                    onChange={(event) => { const target = Number(event.target.value); if (target) void duplicateMine(selected, target); }}
                    disabled={busy === "duplicate"}
                    aria-label="Copy your signature to another page"
                    className="mt-3 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600"
                  >
                    <option value="">Copy this signature to page</option>
                    {Array.from({ length: view.document.pageCount }, (_, index) => index + 1).map((number) => (
                      <option key={number} value={number}>Page {number}</option>
                    ))}
                  </select>
                )}

                {placed && (
                  <button
                    onClick={() => void finishSigning()}
                    disabled={busy === "finish"}
                    className="mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {busy === "finish" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Finish signing
                  </button>
                )}
                {placed && myMarks.length > 1 && (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] text-slate-500"><Copy className="h-3 w-3" /> Your signature is in {myMarks.length} places.</p>
                )}
              </section>

              <section className="rounded-[20px] border border-slate-200 bg-white p-4 shadow-sm">
                {declining ? (
                  <div>
                    <label className="block">
                      <span className="text-xs font-semibold text-slate-600">Why are you declining? (optional)</span>
                      <textarea
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        rows={3}
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0A4FE8]"
                      />
                    </label>
                    <div className="mt-2 flex gap-2">
                      <button
                        onClick={async () => {
                          setBusy("decline");
                          await fetch(`/api/sign-doc/${encodeURIComponent(token)}`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ action: "decline", reason }),
                          }).catch(() => undefined);
                          setBusy(null);
                          await load();
                        }}
                        className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-sm font-semibold text-white"
                      >
                        {busy === "decline" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Confirm
                      </button>
                      <button onClick={() => setDeclining(false)} className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-600">
                        Back
                      </button>
                    </div>
                  </div>
                ) : (
                  <button onClick={() => setDeclining(true)} className="text-sm font-semibold text-slate-500 hover:text-rose-600">
                    I cannot sign this
                  </button>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
