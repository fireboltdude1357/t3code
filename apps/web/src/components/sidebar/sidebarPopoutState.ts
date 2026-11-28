import { useSyncExternalStore } from "react";

export type SidebarPopoutState =
  | { readonly status: "docked" }
  | { readonly status: "popped"; readonly window: Window; readonly root: HTMLElement };

export const DOCKED: SidebarPopoutState = { status: "docked" };

let state: SidebarPopoutState = DOCKED;
let contextMenuDocument: Document | null = null;
const listeners = new Set<() => void>();

export function publishSidebarPopoutState(next: SidebarPopoutState): void {
  state = next;
  contextMenuDocument = null;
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

/** Where a dialog requested now should portal: the popout's root while it has focus. */
export function focusedSidebarPopoutRoot(): HTMLElement | null {
  return state.status === "popped" && focusedSidebarPopoutDocument() !== null ? state.root : null;
}

/** `root` while its popout is still open, so a dialog it started never draws into a closed window. */
export function useOpenSidebarPopoutRoot(root: HTMLElement | null): HTMLElement | null {
  const current = useSidebarPopoutState();
  return current.status === "popped" && current.root === root ? root : null;
}

/**
 * Marks a right-click in the popout, which does not focus its window before the menu opens. Cleared
 * on a task rather than a microtask: microtasks run between the event's listeners, before React's.
 */
export function markSidebarPopoutContextMenu(popoutDocument: Document): void {
  contextMenuDocument = popoutDocument;
  setTimeout(() => {
    if (contextMenuDocument === popoutDocument) contextMenuDocument = null;
  }, 0);
}

/** The popout's document when a menu opening now belongs to it, else null for the main window. */
export function sidebarPopoutMenuDocument(): Document | null {
  return contextMenuDocument ?? focusedSidebarPopoutDocument();
}
