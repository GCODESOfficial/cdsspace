/**
 * Where a searchable select panel opens, and how tall its list may be.
 *
 * Kept apart from the component so the placement can be checked directly:
 * it is pure arithmetic over a field's rectangle and the viewport, and the
 * thing it has to get right - that the options appear beside the control the
 * person just tapped - is not something a render test shows.
 */

export type Rect = { top: number; bottom: number; left: number; width: number };

export type Placement = {
  left: number;
  top: number;
  width: number;
  /** True on narrow screens, which get the title row and a wider panel. */
  mobile: boolean;
  /** How tall the option list may be in the space this placement found. */
  listHeight: number;
};

/** The chrome above the option list: search box, and the title row on mobile. */
function chromeHeight(mobile: boolean) {
  return (mobile ? 49 : 0) + 76;
}

/**
 * Where the panel opens.
 *
 * It is anchored to the field it belongs to, on every width. A narrow screen
 * used to get a sheet pinned to the bottom of the viewport, which on a long
 * form put the options a screen away from the control that opened them: the
 * person taps "Leave type" near the bottom of the page and the choices appear
 * at the top, with no visible connection to what they tapped.
 *
 * It opens below the field when there is room, above it when there is not, and
 * takes whichever side has more room when neither fits, shortening the list to
 * what that side can hold rather than running off the screen.
 */
export function placePanel(rect: Rect, viewportWidth: number, viewportHeight: number): Placement {
  const mobile = viewportWidth < 640;
  const margin = 12;
  const gap = 6;

  const width = mobile
    ? Math.max(0, viewportWidth - margin * 2)
    : Math.min(Math.max(rect.width, 280), viewportWidth - margin * 2);
  const left = mobile
    ? margin
    : Math.min(Math.max(margin, rect.left), viewportWidth - width - margin);

  const chrome = chromeHeight(mobile);
  const wanted = Math.min(320, Math.max(160, viewportHeight * 0.46));
  const below = viewportHeight - rect.bottom - gap - margin;
  const above = rect.top - gap - margin;
  // Below unless above has room and below does not.
  const openAbove = below < chrome + 120 && above > below;
  const room = Math.max(120, (openAbove ? above : below) - chrome);
  const listHeight = Math.min(wanted, room);
  const height = chrome + listHeight;
  const top = openAbove
    ? Math.max(margin, rect.top - gap - height)
    : Math.min(rect.bottom + gap, Math.max(margin, viewportHeight - height - margin));

  return { left, top, width, mobile, listHeight };
}
