// The page cannot read how windows are stacked. The one focused last is in front.
let focusOrder: ReadonlyArray<Window> = [];

/** Records that `view` came to the front of the app's other windows. */
export function noteWindowFocus(view: Window): void {
  focusOrder = [view, ...focusOrder.filter((other) => other !== view && !other.closed)];
}

/** 0 for the front window. One never focused is behind the others. */
export function windowFocusRank(view: Window): number {
  const rank = focusOrder.indexOf(view);
  return rank === -1 ? focusOrder.length : rank;
}

if (typeof window !== "undefined") {
  noteWindowFocus(window);
  window.addEventListener("focus", () => noteWindowFocus(window));
}
