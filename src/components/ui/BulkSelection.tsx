"use client";

/**
 * Ticking several rows and acting on them together.
 *
 * Every list in the dashboard had grown its own one-at-a-time delete, so
 * clearing seventeen bad proposals meant seventeen confirmations. The prospect
 * checklist got a hand-written multi-select first; this is that, taken out so
 * the next list does not have to rediscover the three things it got wrong on
 * the way.
 *
 * What those were, and why this shape:
 *
 * A tick is held by id, never as a flag on the row, so reloading the list or
 * refetching a page cannot carry a stale tick onto a different record that
 * happens to land in the same position.
 *
 * A tick means "this row, here". When the visible set changes (a filter, a
 * tab, a search) ids that are no longer shown drop out of the selection, so a
 * confirmation can never be about rows nobody is looking at. This is the one
 * that matters: without it, ticking three rows and switching tabs leaves a
 * delete button that destroys records off screen.
 *
 * An action only ever receives rows that are currently visible, and is handed
 * the rows themselves rather than the ids, so the caller can name them in the
 * confirmation. "Delete 24 proposals?" is not a question anybody can answer.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

export type BulkSelection<T> = {
  /** The visible, selected rows, in the order they appear. */
  selectedItems: T[];
  selectedCount: number;
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Ticks every visible row, or clears them if all are already ticked. */
  toggleAll: () => void;
  clear: () => void;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
};

export function useBulkSelection<T>(items: T[], getId: (item: T) => string): BulkSelection<T> {
  const [selected, setSelected] = useState<string[]>([]);

  const visibleIds = useMemo(() => items.map(getId), [items, getId]);
  const visibleKey = visibleIds.join(",");

  /**
   * Forget anything that is no longer on screen.
   *
   * Keyed on the ids themselves rather than on the array, because a list that
   * refetches to identical contents would otherwise clear the selection under
   * somebody mid-action.
   */
  useEffect(() => {
    const shown = new Set(visibleIds);
    setSelected((current) => {
      const kept = current.filter((id) => shown.has(id));
      return kept.length === current.length ? current : kept;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedItems = useMemo(
    () => items.filter((item) => selectedSet.has(getId(item))),
    [items, selectedSet, getId],
  );

  const toggle = useCallback((id: string) => {
    setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  }, []);

  const allVisibleSelected = items.length > 0 && selectedItems.length === items.length;

  const toggleAll = useCallback(() => {
    setSelected(allVisibleSelected ? [] : visibleIds);
  }, [allVisibleSelected, visibleIds]);

  const clear = useCallback(() => setSelected([]), []);

  return {
    selectedItems,
    selectedCount: selectedItems.length,
    isSelected: (id: string) => selectedSet.has(id),
    toggle,
    toggleAll,
    clear,
    allVisibleSelected,
    someVisibleSelected: selectedItems.length > 0 && !allVisibleSelected,
  };
}

/**
 * Runs one existing per-row action over every ticked row.
 *
 * Most lists already have a delete endpoint that takes a single id and does
 * its own permission check and archiving. Reusing it row by row keeps all of
 * that rather than adding a second path into the same table that has to
 * remember both.
 *
 * It runs them in order rather than at once, so a list of forty does not open
 * forty connections, and it never stops on the first failure: a row that
 * cannot go must not hide the thirty-nine that did. The caller is told what
 * actually happened, both numbers, so the message can be true.
 */
export async function runBulkAction<T>(
  items: T[],
  run: (item: T) => Promise<void>,
): Promise<{ done: T[]; failed: Array<{ item: T; error: string }> }> {
  const done: T[] = [];
  const failed: Array<{ item: T; error: string }> = [];
  for (const item of items) {
    try {
      await run(item);
      done.push(item);
    } catch (error) {
      failed.push({ item, error: error instanceof Error ? error.message : "It could not be done." });
    }
  }
  return { done, failed };
}

/** One row's tick. Stops the click reaching a row that opens on click. */
export function BulkRowCheckbox({ checked, onChange, label }: {
  checked: boolean;
  onChange: () => void;
  /** Names the row, so the tick is not announced as just "checkbox". */
  label: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={(event) => event.stopPropagation()}
      className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 accent-[#0A4FE8]"
      aria-label={`Select ${label}`}
    />
  );
}

/**
 * The bar above a list: select all, how many are ticked, and what can be done
 * with them.
 *
 * It renders only once the list has rows, and the actions appear only once
 * something is ticked, so a list nobody is selecting in looks exactly as it
 * did before.
 */
export function BulkActionBar<T>({ selection, noun, children, className = "" }: {
  selection: BulkSelection<T>;
  /** Singular noun for the rows, such as "proposal". */
  noun: string;
  /** The actions, shown only when something is ticked. */
  children?: React.ReactNode;
  className?: string;
}) {
  const { selectedCount, allVisibleSelected, someVisibleSelected, toggleAll, clear } = selection;
  return (
    <div className={`mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm ${className}`}>
      <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-600">
        <input
          type="checkbox"
          className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-[#0A4FE8]"
          checked={allVisibleSelected}
          ref={(node) => { if (node) node.indeterminate = someVisibleSelected; }}
          onChange={toggleAll}
          aria-label={allVisibleSelected ? "Clear the selection" : `Select every ${noun} shown`}
        />
        {selectedCount > 0 ? `${selectedCount} selected` : "Select all"}
      </label>
      {selectedCount > 0 && (
        <>
          {children}
          <button type="button" onClick={clear} className="text-sm font-semibold text-slate-500 hover:text-slate-700">
            Clear
          </button>
        </>
      )}
    </div>
  );
}
