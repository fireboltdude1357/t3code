import { useSyncExternalStore } from "react";

import { isForwardingKey } from "../../lib/forwardedKeyScope";

export type SidebarPopoutState =
  | { readonly status: "docked" }
  | {
      readonly status: "popped";
      readonly window: Window;
      readonly root: HTMLElement;
      /** Whether the popout's copied stylesheets have loaded, so the sidebar can render there. */
      readonly styled: boolean;
    };

export const DOCKED: SidebarPopoutState = { status: "docked" };

let state: SidebarPopoutState = DOCKED;
/** Which window the latest right-click landed in, until its menu has opened. */
type ContextMenuMark =
  | { readonly window: "main" }
  | { readonly window: "popout"; readonly document: Document };
let contextMenuMark: ContextMenuMark | null = null;
let contextMenuClearTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

export function publishSidebarPopoutState(next: SidebarPopoutState): void {
  state = next;
  clearContextMenuMark();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSidebarPopoutState(): SidebarPopoutState {
  return state;
}

export function useSidebarPopoutState(): SidebarPopoutState {
  return useSyncExternalStore(subscribe, getSidebarPopoutState, getSidebarPopoutState);
}

/** The popout's document while it has focus, for UI the app draws outside React. */
export function focusedSidebarPopoutDocument(): Document | null {
  if (state.status !== "popped") return null;
  return state.window.document.hasFocus() ? state.window.document : null;
}

/**
 * Gives the main window keyboard focus. In the desktop app only the main process can move focus
 * between windows; a renderer `window.focus()` leaves the popout window focused.
 */
export function focusMainWindow(): void {
  if (window.desktopBridge) void window.desktopBridge.revealWindow().catch(() => undefined);
  else window.focus();
}

/**
 * Where a dialog requested now should portal: the popout's root while it has focus. A shortcut
 * forwarded from the popout acts on the main window, which takes focus right after.
 */
export function focusedSidebarPopoutRoot(): HTMLElement | null {
  if (isForwardingKey()) return null;
  return state.status === "popped" && focusedSidebarPopoutDocument() !== null ? state.root : null;
}

/** The popout's window while it has focus, so a confirmation asked from there opens there. */
export function focusedSidebarPopoutWindow(): Window | null {
  return state.status === "popped" && focusedSidebarPopoutRoot() !== null ? state.window : null;
}

/** `root` while its popout is still open, so a dialog it started never draws into a closed window. */
export function useOpenSidebarPopoutRoot(root: HTMLElement | null): HTMLElement | null {
  const current = useSidebarPopoutState();
  return current.status === "popped" && current.root === root ? root : null;
}

function clearContextMenuMark() {
  if (contextMenuClearTimer !== null) clearTimeout(contextMenuClearTimer);
  contextMenuClearTimer = null;
  contextMenuMark = null;
}

/**
 * Marks which window a right-click landed in, since a right-click does not move focus. Cleared on
 * a task rather than a microtask: microtasks run between the event's listeners, before React's.
 */
export function markSidebarPopoutContextMenu(target: Document | "main"): void {
  clearContextMenuMark();
  contextMenuMark = target === "main" ? { window: "main" } : { window: "popout", document: target };
  contextMenuClearTimer = setTimeout(clearContextMenuMark, 0);
}

/** The popout's document when a menu opening now belongs to it, else null for the main window. */
export function sidebarPopoutMenuDocument(): Document | null {
  if (contextMenuMark === null) return focusedSidebarPopoutDocument();
  return contextMenuMark.window === "popout" ? contextMenuMark.document : null;
}
