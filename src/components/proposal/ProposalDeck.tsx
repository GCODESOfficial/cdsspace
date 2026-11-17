"use client";

/**
 * Landscape CDS Space proposal deck.
 *
 * Nine 16:9 slides rendered from the shared deck model, used by the public
 * proposal link and by the admin live preview. Type sizes are expressed in
 * container query units so a slide reads identically at any width.
 *
 * Decorative artwork comes from the standalone illustrations in
 * /public/proposal-svg, with one window still cropped out of an approved deck
 * export in /public/proposal. A Christmas proposal draws the same slots from
 * /public/proposal-xmas instead: the slides ask for a slot, never a file, so
 * the seasonal deck needed no changes here beyond the lookup.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import {
  PROCESS_COLUMN_LABELS,
  PROCESS_TABLE_COLORS,
  PROPOSAL_ART,
  SLIDE_SOURCE_HEIGHT,
  SLIDE_SOURCE_WIDTH,
  artFor,
  deckListLimit,
  proposalKind,
  type ArtSlot,
  type ProposalDeck as Deck,
  type ProposalKind,
} from "@/lib/proposal-deck";

/**
 * Which kind of proposal these slides are rendering.
 *
 * Carried in context rather than passed down, because every slide would
 * otherwise have to take and forward a prop it does not itself use. A deck
 * rendered without a provider is a standard one, which is what every existing
 * caller means.
 */
const ProposalKindContext = createContext<ProposalKind>("standard");

export function ProposalKindProvider({ kind, children }: { kind: ProposalKind; children: React.ReactNode }) {
  return <ProposalKindContext.Provider value={proposalKind(kind)}>{children}</ProposalKindContext.Provider>;
}

export function useProposalKind() {
  return useContext(ProposalKindContext);
}

/**
 * Inline editing, off by default.
 *
 * The same nine slides serve the client's public link and the admin's
 * presentation view, so rather than fork the deck the editable fields are
 * wrapped in <T>. With no provider above them (the public page) they render as
 * plain text; inside a ProposalEditProvider they become editable in place.
 */
type ListRef = { path: string; index: number; make: () => unknown; focus?: string };
type EditContext = {
  editable: boolean;
  onChange: (path: string, value: string) => void;
  onInsert: (path: string, index: number, item: unknown, focus?: string) => void;
  onRemove: (path: string, index: number, focusAfter?: string) => void;
  focusPath: string | null;
  clearFocus: () => void;
};
const noop = () => {};
const ProposalEdit = createContext<EditContext>({ editable: false, onChange: noop, onInsert: noop, onRemove: noop, focusPath: null, clearFocus: noop });

/**
 * Lists are edited in place too: `onInsert` and `onRemove` add or drop one
 * entry of the list at a dotted path. They are applied to the latest deck by
 * the page, because a field commit and an insert can land in the same tick.
 */
export function ProposalEditProvider({ onChange, onInsert, onRemove, children }: {
  onChange: (path: string, value: string) => void;
  onInsert: (path: string, index: number, item: unknown) => void;
  onRemove: (path: string, index: number) => void;
  children: React.ReactNode;
}) {
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const value = useMemo<EditContext>(() => ({
    editable: true,
    onChange,
    onInsert: (path, index, item, focus) => { onInsert(path, index, item); setFocusPath(`${path}.${index}${focus || ""}`); },
    onRemove: (path, index, focusAfter) => { onRemove(path, index); setFocusPath(focusAfter || null); },
    focusPath,
    clearFocus: () => setFocusPath(null),
  }), [onChange, onInsert, onRemove, focusPath]);
  return (
    <ProposalEdit.Provider value={value}>
      <EditStyles />
      <div className="cds-deck-editing">{children}</div>
    </ProposalEdit.Provider>
  );
}

/**
 * One editable text field. The node is left uncontrolled while it has focus,
 * because rewriting its content mid-edit would drop the caret to the start on
 * every keystroke; it is only synced back from props once the caret has left.
 *
 * A field inside a list (`list`) also adds and removes entries: Enter starts a
 * new entry after it, and Backspace in an empty entry deletes it.
 */
function T({ path, children, style, as = "span", list }: { path: string; children: string; style?: React.CSSProperties; as?: "span" | "div"; list?: ListRef }) {
  const { editable, onChange, onInsert, onRemove, focusPath, clearFocus } = useContext(ProposalEdit);
  const ref = useRef<HTMLElement>(null);
  const focused = useRef(false);
  const skipCommit = useRef(false);
  const value = children ?? "";

  useEffect(() => {
    if (!editable || focused.current) return;
    if (ref.current && ref.current.textContent !== value) ref.current.textContent = value;
  }, [editable, value]);

  // A newly added entry takes the caret with its placeholder selected, so
  // typing replaces it straight away.
  useEffect(() => {
    if (!editable || focusPath !== path || !ref.current) return;
    const node = ref.current;
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    clearFocus();
  }, [editable, focusPath, path, clearFocus]);

  if (!editable) return <>{value}</>;

  const commit = (node: HTMLElement) => {
    const next = (node.textContent || "").replace(/\s+/g, " ").trim();
    if (next !== value) onChange(path, next);
  };

  const Tag = as as "span";
  return (
    <Tag
      ref={ref as React.Ref<HTMLSpanElement>}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      role="textbox"
      aria-label={path.replace(/[._]/g, " ")}
      onFocus={() => { focused.current = true; skipCommit.current = false; }}
      onBlur={(event) => {
        focused.current = false;
        if (skipCommit.current) { skipCommit.current = false; return; }
        commit(event.currentTarget);
      }}
      // Enter commits rather than opening a new line: every field here is one
      // line of copy. In a list it also starts the next entry.
      onKeyDown={(event) => {
        const node = event.currentTarget as HTMLElement;
        if (event.key === "Enter") {
          event.preventDefault();
          commit(node);
          skipCommit.current = true;
          node.blur();
          if (list) onInsert(list.path, list.index + 1, list.make(), list.focus);
          return;
        }
        if (event.key === "Escape") { node.textContent = value; skipCommit.current = true; node.blur(); return; }
        if (event.key === "Backspace" && list && !(node.textContent || "").length) {
          event.preventDefault();
          skipCommit.current = true;
          node.blur();
          onRemove(list.path, list.index, list.index > 0 ? `${list.path}.${list.index - 1}${list.focus || ""}` : undefined);
        }
      }}
      style={{ outline: "none", cursor: "text", borderRadius: "0.25cqw", ...style }}
      className="cds-deck-field"
    >
      {value}
    </Tag>
  );
}

/** Wraps one list entry; in the editor it gets a remove button on hover. */
function Entry({ list, dark = false, children, style }: { list: ListRef; dark?: boolean; children: React.ReactNode; style?: React.CSSProperties }) {
  const { editable, onRemove } = useContext(ProposalEdit);
  return (
    <div className="cds-deck-entry" style={{ position: "relative", ...style }}>
      {children}
      {editable ? (
        <button
          type="button"
          className="cds-deck-remove"
          aria-label="Remove this point"
          title="Remove"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onRemove(list.path, list.index)}
          style={{ color: dark ? BLUE : "#FFFFFF", background: dark ? "#FFFFFF" : "#E11D48" }}
        >
          <X style={{ width: "70%", height: "70%" }} strokeWidth={2.6} />
        </button>
      ) : null}
    </div>
  );
}

/** "Add" at the end of a list in the editor, hidden once the list is full. */
function AddEntry({ path, count, make, focus, label = "Add point", dark = false }: { path: string; count: number; make: () => unknown; focus?: string; label?: string; dark?: boolean }) {
  const { editable, onInsert } = useContext(ProposalEdit);
  if (!editable || count >= deckListLimit(path)) return null;
  return (
    <button
      type="button"
      className="cds-deck-add"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onInsert(path, count, make(), focus)}
      style={{ color: dark ? "#FFFFFF" : BLUE, borderColor: dark ? "rgba(255,255,255,0.55)" : "rgba(0,80,219,0.45)" }}
    >
      <Plus style={{ width: "1em", height: "1em" }} strokeWidth={2.4} /> {label}
    </button>
  );
}

const newText = () => "New point";
const newPoint = () => ({ title: "New point", detail: "Add the detail" });
const newOpportunity = () => ({ title: "New opportunity", detail: "Add the detail", value: "Outcome" });

const BLUE = "#0050DB";
const DEEP = "#003BA6";
const INK = "#07133B";

function Art({ slot, className, style }: { slot: ArtSlot; className?: string; style?: React.CSSProperties }) {
  const kind = useProposalKind();
  const art = artFor(kind, slot);
  // A kind may leave a slot empty, and the slide then runs without the figure.
  if (!art) return null;
  const source = PROPOSAL_ART[art];
  const src = encodeURI(`/${source.src}`);
  const crop = "crop" in source ? source.crop : undefined;

  return (
    <div className={className} style={{ position: "absolute", overflow: "hidden", pointerEvents: "none", ...style }} aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        style={crop
          ? {
            // Cropped window onto a full slide export.
            position: "absolute",
            width: `${(SLIDE_SOURCE_WIDTH / source.w) * 100}%`,
            height: `${(SLIDE_SOURCE_HEIGHT / source.h) * 100}%`,
            maxWidth: "none",
            left: `${(-crop.x / source.w) * 100}%`,
            top: `${(-crop.y / source.h) * 100}%`,
          }
          : {
            // Standalone artwork: drawn whole and letterboxed, never stretched.
            width: "100%",
            height: "100%",
            objectFit: "contain",
            objectPosition: "center",
          }}
      />
    </div>
  );
}

function Slide({ children, dark = false, page, id, note }: { children: React.ReactNode; dark?: boolean; page?: number; id?: string; note?: React.ReactNode }) {
  return (
    <section
      id={id}
      style={{
        containerType: "inline-size",
        position: "relative",
        aspectRatio: "16 / 9",
        width: "100%",
        overflow: "hidden",
        background: dark ? BLUE : "#FFFFFF",
        color: dark ? "#FFFFFF" : INK,
        border: dark ? "none" : `1px solid ${dark ? "transparent" : "#DCE7FB"}`,
        borderRadius: "1.2cqw",
        boxShadow: "0 18px 60px rgba(7,19,59,0.10)",
        fontFamily: '"Neue Campton", ui-sans-serif, system-ui, sans-serif',
      }}
    >
      {children}
      {page ? <Footer dark={dark} page={page} note={note} /> : null}
    </section>
  );
}

function Footer({ dark, page, note }: { dark: boolean; page: number; note?: React.ReactNode }) {
  const line = dark ? "rgba(255,255,255,0.5)" : "#B9D0F7";
  return (
    <div style={{ position: "absolute", left: "7.2cqw", right: "7.2cqw", bottom: "4.4cqw", display: "flex", alignItems: "stretch", gap: "0.6cqw", fontSize: "1.05cqw" }}>
      {note ? (
        // A slide with its own footnote runs it in the footer row so it sits
        // beside the page number instead of landing on top of it.
        <div style={{ flex: 1, borderRadius: "0.55cqw", background: BLUE, color: "#FFFFFF", padding: "0.85cqw 1.2cqw", fontWeight: 600 }}>
          {note}
        </div>
      ) : (
      <div style={{ flex: 1, border: `1px solid ${line}`, borderRadius: "0.55cqw", padding: "0.85cqw 1.2cqw", color: dark ? "rgba(255,255,255,0.85)" : BLUE }}>
        partner with us at <strong style={{ fontWeight: 700 }}>cdsspace.pro</strong>
      </div>
      )}
      <div style={{ width: "3.2cqw", display: "grid", placeItems: "center", borderRadius: "0.55cqw", background: dark ? "#FFFFFF" : BLUE, color: dark ? BLUE : "#FFFFFF", fontWeight: 700 }}>
        {String(page).padStart(2, "0")}
      </div>
    </div>
  );
}

function Heading({ children, dark = false }: { children: React.ReactNode; dark?: boolean }) {
  return (
    <h2 style={{ margin: 0, fontSize: "3.05cqw", lineHeight: 1.1, fontWeight: 700, letterSpacing: "-0.01em", color: dark ? "#FFFFFF" : BLUE }}>
      {children}
    </h2>
  );
}

function Bullet({ dark }: { dark: boolean }) {
  return (
    <span
      style={{
        marginTop: "0.55cqw",
        flex: "none",
        width: "0.85cqw",
        height: "0.85cqw",
        borderRadius: "999px",
        background: dark ? "#FFFFFF" : BLUE,
        opacity: dark ? 0.9 : 1,
      }}
    />
  );
}

function formatDate(value?: string) {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

export interface ProposalDeckProps {
  deck: Deck;
  brandName: string;
  createdAt?: string;
  coverUrl?: string | null;
}

export function CoverSlide({ deck, brandName, createdAt, coverUrl }: ProposalDeckProps) {
  const kind = useProposalKind();
  return (
    <Slide dark>
      {coverUrl ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={coverUrl} alt={`${brandName} proposal cover`} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
        </>
      ) : (
        <>
          {/* The standard cover map runs the full width under the title. The
              Christmas figure is a standalone illustration, so it sits to the
              right of the text instead of behind it. */}
          {kind === "xmas"
            ? <Art slot="cover" style={{ right: "3cqw", bottom: "6cqw", width: "40%", height: "62%" }} />
            : <Art slot="cover" style={{ left: 0, right: 0, bottom: 0, height: "70%" }} />}
          <div style={{ position: "absolute", top: "9cqw", left: "7.2cqw", right: kind === "xmas" ? "46cqw" : "24cqw" }}>
            <h1 style={{ margin: 0, fontSize: "4.3cqw", lineHeight: 1.05, fontWeight: 700, letterSpacing: "-0.015em" }}><T path="cover.title">{deck.cover.title}</T></h1>
            <p style={{ margin: "1.2cqw 0 0", fontSize: "1.9cqw", lineHeight: 1.35, color: "rgba(255,255,255,0.92)" }}><T path="cover.subtitle">{deck.cover.subtitle}</T></p>
          </div>
          <div style={{ position: "absolute", top: "8.4cqw", right: "7.2cqw", width: "9cqw" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/mlogo.svg" alt="CDS Space" style={{ width: "100%", filter: "brightness(0) invert(1)" }} />
          </div>
          <div style={{ position: "absolute", left: "7.2cqw", bottom: "9cqw", fontSize: "1.2cqw", color: "rgba(255,255,255,0.9)" }}>
            <div style={{ fontWeight: 700 }}>Prepared for <T path="cover.prepared_for">{deck.cover.prepared_for || brandName}</T></div>
            <div style={{ marginTop: "0.4cqw", opacity: 0.8 }}>{formatDate(createdAt)}</div>
          </div>
        </>
      )}
    </Slide>
  );
}

export function WhoWeAreSlide({ deck }: { deck: Deck }) {
  return (
    <Slide page={2}>
      <Art slot="whoWeAre" style={{ right: 0, top: "4%", width: "40%", height: "78%" }} />
      <div style={{ position: "absolute", top: "8.4cqw", left: "7.2cqw", width: "50%" }}>
        <Heading><T path="who_we_are.heading">{deck.who_we_are.heading}</T></Heading>
        <div style={{ marginTop: "2.4cqw", display: "grid", gap: "1.2cqw", fontSize: "1.35cqw", lineHeight: 1.55, color: "#1F2A44" }}>
          {deck.who_we_are.body.map((paragraph, index) => {
            const list = { path: "who_we_are.body", index, make: () => "New paragraph" };
            return <Entry key={index} list={list}><p style={{ margin: 0 }}><T path={`who_we_are.body.${index}`} list={list}>{paragraph}</T></p></Entry>;
          })}
          <AddEntry path="who_we_are.body" count={deck.who_we_are.body.length} make={() => "New paragraph"} label="Add paragraph" />
        </div>
      </div>
    </Slide>
  );
}

export function BigPictureSlide({ deck }: { deck: Deck }) {
  return (
    <Slide page={3}>
      <Art slot="bigPicture" style={{ right: 0, top: "12%", width: "34%", height: "66%" }} />
      <div style={{ position: "absolute", top: "8.4cqw", left: "7.2cqw", width: "62%" }}>
        <Heading><T path="big_picture.heading">{deck.big_picture.heading}</T></Heading>
        <p style={{ margin: "1.6cqw 0 0", fontSize: "1.35cqw", lineHeight: 1.55, color: "#1F2A44" }}><T path="big_picture.intro">{deck.big_picture.intro}</T></p>
        <div style={{ marginTop: "2cqw", display: "grid", gap: "1cqw" }}>
          {deck.big_picture.outcomes.map((outcome, index) => {
            const list = { path: "big_picture.outcomes", index, make: newPoint, focus: ".title" };
            return (
              <Entry key={index} list={list} style={{ display: "flex", gap: "1cqw", alignItems: "flex-start" }}>
                <Bullet dark={false} />
                <div>
                  <strong style={{ display: "block", fontSize: "1.4cqw", color: INK }}><T path={`big_picture.outcomes.${index}.title`}>{outcome.title}</T></strong>
                  <span style={{ display: "block", marginTop: "0.3cqw", fontSize: "1.2cqw", lineHeight: 1.5, color: "#5C6C8B" }}><T path={`big_picture.outcomes.${index}.detail`} list={list}>{outcome.detail}</T></span>
                </div>
              </Entry>
            );
          })}
          <AddEntry path="big_picture.outcomes" count={deck.big_picture.outcomes.length} make={newPoint} focus=".title" />
        </div>
      </div>
    </Slide>
  );
}

export function RewindSlide({ deck }: { deck: Deck }) {
  return (
    <Slide dark page={4}>
      <Art slot="opportunities" style={{ right: 0, top: 0, width: "34%", height: "78%" }} />
      <div style={{ position: "absolute", top: "8.4cqw", left: "7.2cqw", width: "57%" }}>
        <Heading dark><T path="rewind.heading">{deck.rewind.heading}</T></Heading>
        <p style={{ margin: "1.6cqw 0 0", fontSize: "1.4cqw", lineHeight: 1.55, color: "rgba(255,255,255,0.92)" }}><T path="rewind.intro">{deck.rewind.intro}</T></p>
        <div style={{ marginTop: "1.8cqw", display: "grid", gap: "0.9cqw" }}>
          {deck.rewind.problems.map((problem, index) => {
            const list = { path: "rewind.problems", index, make: newText };
            return (
              <Entry key={index} list={list} dark style={{ display: "flex", gap: "1cqw", alignItems: "flex-start", fontSize: "1.25cqw", lineHeight: 1.5, color: "rgba(255,255,255,0.95)" }}>
                <Bullet dark />
                <span><T path={`rewind.problems.${index}`} list={list}>{problem}</T></span>
              </Entry>
            );
          })}
          <AddEntry path="rewind.problems" count={deck.rewind.problems.length} make={newText} dark />
        </div>
      </div>
    </Slide>
  );
}

export function OpportunitiesSlide({ deck }: { deck: Deck }) {
  return (
    <Slide page={5}>
      <div style={{ position: "absolute", top: "8.4cqw", left: "7.2cqw", right: "7.2cqw" }}>
        <Heading><T path="opportunities.heading">{deck.opportunities.heading}</T></Heading>
        <p style={{ margin: "1.2cqw 0 0", width: "62%", fontSize: "1.3cqw", lineHeight: 1.5, color: "#1F2A44" }}><T path="opportunities.intro">{deck.opportunities.intro}</T></p>
        <div style={{ marginTop: "1.8cqw", display: "grid", gridTemplateColumns: deck.opportunities.items.length > 2 ? "repeat(2, 1fr)" : "1fr", gap: "0.5cqw", borderRadius: "0.9cqw", overflow: "hidden" }}>
          {deck.opportunities.items.slice(0, deckListLimit("opportunities.items")).map((item, index) => {
            const list = { path: "opportunities.items", index, make: newOpportunity, focus: ".title" };
            return (
              <Entry key={index} list={list} dark style={{ background: BLUE, color: "#FFFFFF", padding: "1.4cqw 1.6cqw" }}>
                <strong style={{ display: "block", fontSize: "1.35cqw" }}><T path={`opportunities.items.${index}.title`}>{item.title}</T></strong>
                <span style={{ display: "block", marginTop: "0.5cqw", fontSize: "1.1cqw", lineHeight: 1.5, color: "rgba(255,255,255,0.92)" }}><T path={`opportunities.items.${index}.detail`}>{item.detail}</T></span>
                {item.value ? <span style={{ display: "inline-block", marginTop: "0.8cqw", padding: "0.35cqw 0.8cqw", borderRadius: "999px", background: "rgba(255,255,255,0.18)", fontSize: "0.95cqw", fontWeight: 700 }}><T path={`opportunities.items.${index}.value`}>{item.value}</T></span> : null}
              </Entry>
            );
          })}
        </div>
        <div style={{ marginTop: "0.8cqw" }}>
          <AddEntry path="opportunities.items" count={deck.opportunities.items.length} make={newOpportunity} focus=".title" label="Add card" />
        </div>
      </div>
    </Slide>
  );
}

/** The round check that marks each item in the process table. */
function ProcessCheck() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden style={{ flex: "none", width: "0.95cqw", height: "0.95cqw", marginTop: "0.12cqw" }}>
      <circle cx="8" cy="8" r="8" fill={PROCESS_TABLE_COLORS.accent} />
      <path d="M4.6 8.3l2.3 2.3 4.6-4.9" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ProcessSlide({ deck }: { deck: Deck }) {
  const kind = useProposalKind();
  const colors = PROCESS_TABLE_COLORS;
  const process = deck.process;
  const columns: Array<{ key: string; title: string; titlePath?: string; caption?: string; summary?: string; listLabel?: string; items: string[]; listPath: string; output?: string }> = [
    { key: "problem", title: PROCESS_COLUMN_LABELS[kind].first, items: process.problems, listPath: "process.problems" },
    ...process.stages.map((stage, index) => ({
      key: `stage-${index}`,
      title: stage.step,
      titlePath: `process.stages.${index}`,
      caption: stage.caption,
      summary: stage.summary,
      listLabel: stage.list_label,
      items: stage.items,
      listPath: `process.stages.${index}.items`,
      output: stage.output,
    })),
    { key: "payoff", title: PROCESS_COLUMN_LABELS[kind].last, items: process.payoff, listPath: "process.payoff" },
  ];

  return (
    <Slide page={6} note={<T path="process.duration_note">{process.duration_note}</T>}>
      <div style={{ position: "absolute", top: "5.2cqw", left: "4.4cqw", right: "4.4cqw" }}>
        <Heading><T path="process.heading">{process.heading}</T></Heading>
        <p style={{ margin: "0.7cqw 0 0", fontSize: "1.1cqw", color: "#1F2A44" }}><T path="process.intro">{process.intro}</T></p>

        {/* Live text in the approved design (public/transform.svg), sized to
            fill the slide down to the footer so it stays crisp and readable. */}
        <div style={{ marginTop: "1.2cqw", display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gridTemplateRows: "4.6cqw 29.4cqw", color: colors.text }}>
          {columns.map((column, index) => {
            const edge = index === 0 || index === columns.length - 1;
            const field = (key: string) => `${column.titlePath}.${key}`;
            return (
              <div key={column.key} style={{ display: "contents" }}>
                <div style={{ gridRow: 1, gridColumn: index + 1, background: colors.headers[index], color: edge ? "#FFFFFF" : colors.text, padding: "0 0.85cqw", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                  <strong style={{ display: "block", fontSize: edge ? "1.3cqw" : "1.25cqw", fontWeight: 700, lineHeight: 1.15 }}>
                    {column.titlePath ? <T path={field("step")}>{column.title}</T> : column.title}
                  </strong>
                  {column.caption !== undefined ? <span style={{ display: "block", marginTop: "0.2cqw", fontSize: "0.74cqw", lineHeight: 1.25 }}><T path={field("caption")}>{column.caption}</T></span> : null}
                </div>
                <div style={{ gridRow: 2, gridColumn: index + 1, background: colors.bodies[index], padding: "1.15cqw 0.85cqw 1cqw", display: "flex", flexDirection: "column", fontSize: "0.94cqw", lineHeight: 1.28, minHeight: 0, overflow: "hidden" }}>
                  {column.summary !== undefined ? <p style={{ margin: 0 }}><T path={field("summary")}>{column.summary}</T></p> : null}
                  {column.listLabel !== undefined ? <span style={{ margin: "0.75cqw 0 0.4cqw", fontWeight: 700, color: colors.accent }}><T path={field("list_label")}>{column.listLabel}</T></span> : null}
                  <div style={{ display: "grid", gap: edge ? "0.7cqw" : "0.36cqw" }}>
                    {column.items.map((entry, itemIndex) => {
                      const list = { path: column.listPath, index: itemIndex, make: newText };
                      return (
                        <Entry key={itemIndex} list={list} style={{ display: "flex", gap: "0.5cqw", alignItems: "flex-start" }}>
                          <ProcessCheck /><span style={{ minWidth: 0 }}><T path={`${column.listPath}.${itemIndex}`} list={list}>{entry}</T></span>
                        </Entry>
                      );
                    })}
                  </div>
                  <div style={{ marginTop: "0.5cqw", fontSize: "0.8cqw" }}>
                    <AddEntry path={column.listPath} count={column.items.length} make={newText} label="Add" />
                  </div>
                  {column.output !== undefined ? (
                    <div style={{ marginTop: "auto", paddingTop: "0.9cqw" }}>
                      <span style={{ display: "block", color: colors.accent }}>Output</span>
                      <span style={{ display: "block", marginTop: "0.15cqw", fontWeight: 700 }}><T path={field("output")}>{column.output}</T></span>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Slide>
  );
}

export function PayoffSlide({ deck }: { deck: Deck }) {
  return (
    <Slide dark page={7}>
      <Art slot="payoff" style={{ right: 0, top: "8%", width: "32%", height: "76%" }} />
      <div style={{ position: "absolute", top: "8.4cqw", left: "7.2cqw", width: "58%" }}>
        <Heading dark><T path="payoff.heading">{deck.payoff.heading}</T></Heading>
        <p style={{ margin: "1.2cqw 0 0", fontSize: "1.3cqw", lineHeight: 1.5, color: "rgba(255,255,255,0.92)" }}><T path="payoff.intro">{deck.payoff.intro}</T></p>
        <div style={{ marginTop: "1.6cqw", display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "0.9cqw 1.4cqw" }}>
          {deck.payoff.items.map((entry, index) => {
            const list = { path: "payoff.items", index, make: newText };
            return (
              <Entry key={index} list={list} dark style={{ display: "flex", gap: "0.8cqw", alignItems: "flex-start", fontSize: "1.15cqw", lineHeight: 1.4 }}>
                <Bullet dark /><span><T path={`payoff.items.${index}`} list={list}>{entry}</T></span>
              </Entry>
            );
          })}
        </div>
        <div style={{ marginTop: "1cqw" }}>
          <AddEntry path="payoff.items" count={deck.payoff.items.length} make={newText} dark />
        </div>
      </div>
    </Slide>
  );
}

export function KickoffSlide({ deck }: { deck: Deck }) {
  return (
    <Slide page={8}>
      <div style={{ position: "absolute", top: "8.4cqw", left: "7.2cqw", right: "7.2cqw" }}>
        <Heading><T path="kickoff.heading">{deck.kickoff.heading}</T></Heading>
        <p style={{ margin: "1cqw 0 0", fontSize: "1.3cqw", lineHeight: 1.5, color: "#1F2A44" }}><T path="kickoff.intro">{deck.kickoff.intro}</T></p>
        <div style={{ marginTop: "2cqw", display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "0.9cqw" }}>
          {deck.kickoff.steps.slice(0, deckListLimit("kickoff.steps")).map((step, index) => (
            <Entry key={index} list={{ path: "kickoff.steps", index, make: newPoint, focus: ".title" }} dark={index === 0} style={{ borderRadius: "0.8cqw", background: index === 0 ? BLUE : "#EDF3FE", color: index === 0 ? "#FFFFFF" : INK, padding: "1.2cqw 1cqw", minHeight: "12cqw" }}>
              <span style={{ display: "grid", placeItems: "center", width: "2cqw", height: "2cqw", borderRadius: "999px", background: index === 0 ? "rgba(255,255,255,0.2)" : BLUE, color: "#FFFFFF", fontSize: "1cqw", fontWeight: 700 }}>{index + 1}</span>
              <strong style={{ display: "block", marginTop: "0.9cqw", fontSize: "1.05cqw", lineHeight: 1.3 }}><T path={`kickoff.steps.${index}.title`}>{step.title}</T></strong>
              <span style={{ display: "block", marginTop: "0.5cqw", fontSize: "0.9cqw", lineHeight: 1.45, color: index === 0 ? "rgba(255,255,255,0.9)" : "#5C6C8B" }}><T path={`kickoff.steps.${index}.detail`}>{step.detail}</T></span>
            </Entry>
          ))}
        </div>
        <div style={{ marginTop: "0.9cqw" }}>
          <AddEntry path="kickoff.steps" count={deck.kickoff.steps.length} make={newPoint} focus=".title" label="Add step" />
        </div>
      </div>
    </Slide>
  );
}

export function CtaSlide({ deck }: { deck: Deck }) {
  // No page prop: the closing slide runs without footer chrome.
  return (
    <Slide dark>
      <div style={{ position: "absolute", top: "12cqw", left: "7.2cqw", right: "7.2cqw", maxWidth: "68%" }}>
        <Heading dark><T path="cta.heading">{deck.cta.heading}</T></Heading>
        <p style={{ margin: "1.2cqw 0 0", fontSize: "1.3cqw", lineHeight: 1.55, color: "rgba(255,255,255,0.92)" }}><T path="cta.body">{deck.cta.body}</T></p>
        {/* Two ways to answer. Booking a time suits a reader who is ready;
            replying suits one who has a question first, and asking them to
            copy an address out of the footer to do that loses the reply. */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.9cqw", marginTop: "1.8cqw" }}>
          <a
            href={deck.cta.primary_url}
            target="_blank"
            rel="noreferrer"
            style={{ display: "inline-block", padding: "1cqw 2cqw", borderRadius: "999px", background: "#FFFFFF", color: BLUE, fontSize: "1.2cqw", fontWeight: 700, textDecoration: "none" }}
          >
            <T path="cta.primary_label">{deck.cta.primary_label}</T>
          </a>
          <a
            href={`mailto:${deck.cta.email}?subject=${encodeURIComponent(`Re: ${deck.cover.title}`)}`}
            style={{ display: "inline-block", padding: "1cqw 2cqw", borderRadius: "999px", background: "transparent", color: "#FFFFFF", fontSize: "1.2cqw", fontWeight: 700, textDecoration: "none", boxShadow: "inset 0 0 0 0.12cqw rgba(255,255,255,0.75)" }}
          >
            <T path="cta.secondary_label">{deck.cta.secondary_label}</T>
          </a>
        </div>
        <p style={{ margin: "1.4cqw 0 0", fontSize: "1.05cqw", color: "rgba(255,255,255,0.85)" }}>
          {deck.cta.primary_url}
          <br />
          {deck.cta.email}
        </p>
      </div>
      <div style={{ position: "absolute", inset: 0, background: `linear-gradient(90deg, ${DEEP}00 0%, ${DEEP}00 100%)`, pointerEvents: "none" }} />
    </Slide>
  );
}

/**
 * The editing affordance. Scoped to the provider so a client reading the public
 * link never sees a hover state on text they cannot change.
 */
function EditStyles() {
  return (
    <style>{`
      .cds-deck-editing .cds-deck-field {
        transition: background-color 120ms ease, box-shadow 120ms ease;
      }
      .cds-deck-editing .cds-deck-field:hover {
        background-color: rgba(10,79,232,0.10);
        box-shadow: 0 0 0 0.25cqw rgba(10,79,232,0.10);
      }
      .cds-deck-editing .cds-deck-field:focus {
        background-color: rgba(255,255,255,0.92);
        box-shadow: 0 0 0 0.25cqw #0A4FE8;
        color: #07133B;
      }
      .cds-deck-editing .cds-deck-remove {
        position: absolute;
        top: -0.6cqw;
        right: -0.6cqw;
        z-index: 2;
        display: grid;
        place-items: center;
        width: 1.5cqw;
        height: 1.5cqw;
        min-width: 18px;
        min-height: 18px;
        border: 0;
        border-radius: 999px;
        box-shadow: 0 2px 8px rgba(7,19,59,0.25);
        cursor: pointer;
        opacity: 0;
        transition: opacity 120ms ease;
      }
      .cds-deck-editing .cds-deck-entry:hover > .cds-deck-remove,
      .cds-deck-editing .cds-deck-entry:focus-within > .cds-deck-remove,
      .cds-deck-editing .cds-deck-remove:focus-visible {
        opacity: 1;
      }
      .cds-deck-editing .cds-deck-add {
        display: inline-flex;
        align-items: center;
        gap: 0.4em;
        padding: 0.3em 0.8em;
        border: 1px dashed;
        border-radius: 999px;
        background: transparent;
        font: inherit;
        font-size: max(0.9cqw, 11px);
        font-weight: 600;
        cursor: pointer;
        opacity: 0.75;
      }
      .cds-deck-editing .cds-deck-add:hover { opacity: 1; }
      @media (hover: none) {
        .cds-deck-editing .cds-deck-remove { opacity: 1; }
      }
      .cds-deck-editing .cds-deck-field:empty::before {
        content: "Empty";
        opacity: 0.45;
      }
    `}</style>
  );
}

export const PROPOSAL_SLIDE_LABELS = [
  "Title",
  "Who We Are",
  "The Big Picture",
  "Rewind",
  "The Opportunities",
  "Our Process",
  "The Payoff",
  "Kickoff",
  "Call to action",
] as const;

export default function ProposalDeckView({ deck, brandName, createdAt, coverUrl, gap = "clamp(16px, 2vw, 28px)" }: ProposalDeckProps & { gap?: string }) {
  return (
    <div style={{ display: "grid", gap }}>
      <CoverSlide deck={deck} brandName={brandName} createdAt={createdAt} coverUrl={coverUrl} />
      <WhoWeAreSlide deck={deck} />
      <BigPictureSlide deck={deck} />
      <RewindSlide deck={deck} />
      <OpportunitiesSlide deck={deck} />
      <ProcessSlide deck={deck} />
      <PayoffSlide deck={deck} />
      <KickoffSlide deck={deck} />
      <CtaSlide deck={deck} />
    </div>
  );
}
