import { SIDEBAR_POPOUT_FRAME_NAME } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { createContext, use, useSyncExternalStore } from "react";

import { isEditableFocused } from "../../lib/editableFocus";
import { getLocalStorageItem, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { m } from "../../i18n/messages";
import {
  readSidebarPopoutBounds,
  shouldForwardPopoutKey,
  SIDEBAR_POPOUT_BOUNDS_STORAGE_KEY,
  SIDEBAR_POPOUT_OPEN_STORAGE_KEY,
  SidebarPopoutBounds,
  sidebarPopoutFeatures,
} from "./sidebarPopout.logic";

export type SidebarPopoutState =
  | { readonly status: "docked" }
  | { readonly status: "popped"; readonly window: Window; readonly root: HTMLElement };

const DOCKED: SidebarPopoutState = { status: "docked" };
const BOUNDS_SAVE_DELAY_MS = 300;
// Quitting closes the popout and the main window in no fixed order. When the main page
// unloads this soon after the popout, the user quit rather than docked, so it reopens.
const CLOSED_BY_USER_DELAY_MS = 1_000;

let state: SidebarPopoutState = DOCKED;
let teardown: (() => void) | null = null;
const listeners = new Set<() => void>();
const dockListeners = new Set<() => void>();

function publish(next: SidebarPopoutState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const SidebarPopoutContext = createContext(false);

/** Whether this subtree renders in the popped-out sidebar window. */
export function useInSidebarPopout(): boolean {
  return use(SidebarPopoutContext);
}

export function getSidebarPopoutState(): SidebarPopoutState {
  return state;
}

export function useSidebarPopoutState(): SidebarPopoutState {
  return useSyncExternalStore(subscribe, getSidebarPopoutState, getSidebarPopoutState);
}

function rememberPoppedOut(poppedOut: boolean) {
  writeLocalStorageValue(SIDEBAR_POPOUT_OPEN_STORAGE_KEY, poppedOut, false, Schema.Boolean);
}

export function wasSidebarPoppedOut(): boolean {
  try {
    return getLocalStorageItem(SIDEBAR_POPOUT_OPEN_STORAGE_KEY, Schema.Boolean) ?? false;
  } catch {
    return false;
  }
}

function readSavedBounds(): SidebarPopoutBounds | null {
  try {
    return getLocalStorageItem(SIDEBAR_POPOUT_BOUNDS_STORAGE_KEY, SidebarPopoutBounds);
  } catch {
    return null;
  }
}

function saveBounds(popout: Window) {
  writeLocalStorageValue(
    SIDEBAR_POPOUT_BOUNDS_STORAGE_KEY,
    readSidebarPopoutBounds(popout),
    null,
    Schema.NullOr(SidebarPopoutBounds),
  );
}

function mirrorAttributes(source: Element, target: Element) {
  for (const { name } of Array.from(target.attributes)) {
    if (!source.hasAttribute(name)) target.removeAttribute(name);
  }
  for (const { name, value } of Array.from(source.attributes)) {
    if (target.getAttribute(name) !== value) target.setAttribute(name, value);
  }
}

/** Keeps the popout's stylesheets in the main head's order, reusing clones so links never refetch. */
function syncStylesheets(source: Document, target: Document, clones: Map<Element, Element>) {
  const sheets = Array.from(source.head.querySelectorAll('link[rel="stylesheet"], style'));
  const live = new Set(sheets);
  for (const [original, clone] of clones) {
    if (live.has(original)) continue;
    clone.remove();
    clones.delete(original);
  }
  let next = target.head.firstElementChild?.nextSibling ?? null;
  for (const sheet of sheets) {
    let clone = clones.get(sheet);
    if (!clone) {
      clone = target.importNode(sheet, true);
      clones.set(sheet, clone);
    } else {
      mirrorAttributes(sheet, clone);
      if (clone.textContent !== sheet.textContent) clone.textContent = sheet.textContent;
    }
    if (clone === next) next = next.nextSibling;
    else target.head.insertBefore(clone, next);
  }
}

function prepareDocument(popout: Window): { root: HTMLElement; dispose: () => void } {
  const target = popout.document;
  const title = target.createElement("title");
  title.textContent = m(msg("Threads"));
  target.head.replaceChildren(title);
  const clones = new Map<Element, Element>();
  const syncAll = () => {
    syncStylesheets(document, target, clones);
    mirrorAttributes(document.documentElement, target.documentElement);
    mirrorAttributes(document.body, target.body);
  };
  syncAll();
  // Vite injects and rewrites style tags at runtime, and appearance settings restyle <html>.
  const observer = new MutationObserver(syncAll);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.body, { attributes: true });

  const root = target.createElement("div");
  root.className = "flex h-dvh flex-col overflow-hidden bg-sidebar text-sidebar-foreground";
  target.body.replaceChildren(root);
  return { root, dispose: () => observer.disconnect() };
}

function forwardUnhandledKeys(popout: Window): () => void {
  const forward = (event: KeyboardEvent) => {
    if (
      !shouldForwardPopoutKey({
        type: event.type,
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        targetIsEditable: isEditableFocused(event.target),
      })
    ) {
      return;
    }
    const forwarded = new KeyboardEvent(event.type, {
      key: event.key,
      code: event.code,
      location: event.location,
      repeat: event.repeat,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(forwarded);
    if (!forwarded.defaultPrevented) return;
    event.preventDefault();
    // The shortcut acted on the main window, such as opening the command palette.
    if (event.type === "keydown") window.focus();
  };
  popout.addEventListener("keydown", forward);
  popout.addEventListener("keyup", forward);
  return () => {
    popout.removeEventListener("keydown", forward);
    popout.removeEventListener("keyup", forward);
  };
}

function settleDocked() {
  teardown?.();
  teardown = null;
  publish(DOCKED);
  for (const listener of dockListeners) listener();
}

/** Runs each time the sidebar returns to the main window, however it was docked. */
export function onSidebarDocked(listener: () => void): () => void {
  dockListeners.add(listener);
  return () => {
    dockListeners.delete(listener);
  };
}

function forgetPoppedOutUnlessMainUnloads() {
  const cancel = () => clearTimeout(timer);
  const timer = setTimeout(() => {
    window.removeEventListener("pagehide", cancel);
    rememberPoppedOut(false);
  }, CLOSED_BY_USER_DELAY_MS);
  window.addEventListener("pagehide", cancel, { once: true });
}

/** Opens the thread sidebar in its own window; returns false when the browser blocked it. */
export function popOutSidebar(): boolean {
  if (state.status === "popped") {
    state.window.focus();
    return true;
  }
  const popout = window.open(
    "",
    SIDEBAR_POPOUT_FRAME_NAME,
    sidebarPopoutFeatures(readSavedBounds()),
  );
  if (!popout) return false;

  const { root, dispose } = prepareDocument(popout);
  const stopForwarding = forwardUnhandledKeys(popout);
  let boundsTimer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => saveBounds(popout), BOUNDS_SAVE_DELAY_MS);
  };
  const onPopoutHide = () => {
    saveBounds(popout);
    settleDocked();
    forgetPoppedOutUnlessMainUnloads();
  };
  const onMainHide = () => {
    settleDocked();
    popout.close();
  };
  popout.addEventListener("resize", onResize);
  popout.addEventListener("pagehide", onPopoutHide);
  window.addEventListener("pagehide", onMainHide);
  teardown = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    dispose();
    stopForwarding();
    popout.removeEventListener("resize", onResize);
    popout.removeEventListener("pagehide", onPopoutHide);
    window.removeEventListener("pagehide", onMainHide);
  };
  rememberPoppedOut(true);
  publish({ status: "popped", window: popout, root });
  return true;
}

/** Returns the sidebar to the main window and closes the popout. */
export function dockSidebar(): void {
  if (state.status !== "popped") return;
  const popout = state.window;
  saveBounds(popout);
  rememberPoppedOut(false);
  settleDocked();
  popout.close();
}

/** The popout's document while it has focus, for UI the app draws outside React. */
export function focusedSidebarPopoutDocument(): Document | null {
  if (state.status !== "popped") return null;
  return state.window.document.hasFocus() ? state.window.document : null;
}
