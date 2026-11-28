import { SIDEBAR_POPOUT_FRAME_NAME } from "@t3tools/contracts";
import { useLocation } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { createContext, use, useSyncExternalStore } from "react";

import { isElement } from "../../lib/domRealm";
import { isEditableFocused } from "../../lib/editableFocus";
import { dispatchForwardedKey } from "../../lib/forwardedKeyScope";
import { getLocalStorageItem, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { m } from "../../i18n/messages";
import { subscribeThemeCss } from "../../themeCss";
import { SIDEBAR_MOBILE_QUERY } from "../ui/sidebarState";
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
let cancelForget: (() => void) | null = null;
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

/** The shell has a sidebar to pop out: any page but Welcome, wider than the mobile sheet. */
export function useSidebarPopoutAllowed(): boolean {
  const hasSidebar = useLocation({ select: (location) => location.pathname !== "/welcome" });
  const isMobile = useMediaQuery(SIDEBAR_MOBILE_QUERY);
  return hasSidebar && !isMobile;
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
  if (popout.closed || popout.innerWidth === 0 || popout.innerHeight === 0) return;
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

const isStylesheet = (node: Node) =>
  isElement(node) && node.matches('link[rel="stylesheet"], style');

const touchesStylesheets = (record: MutationRecord) =>
  isStylesheet(record.target) ||
  (record.type === "characterData" && record.target.parentNode?.nodeName === "STYLE") ||
  Array.from(record.addedNodes).some(isStylesheet) ||
  Array.from(record.removedNodes).some(isStylesheet);

function prepareDocument(popout: Window): { root: HTMLElement; dispose: () => void } {
  const target = popout.document;
  const title = target.createElement("title");
  title.textContent = m(msg("Threads"));
  target.head.replaceChildren(title);
  const clones = new Map<Element, Element>();
  const syncHtml = () => mirrorAttributes(document.documentElement, target.documentElement);
  // Only the class: resize drags set cursor styles on the main body, and the popout's own
  // scroll lock sets styles on its body.
  const syncBodyClass = () => {
    if (target.body.className !== document.body.className) {
      target.body.className = document.body.className;
    }
  };
  syncStylesheets(document, target, clones);
  syncHtml();
  syncBodyClass();
  // Vite injects and rewrites style tags at runtime, and appearance settings restyle <html>.
  const headObserver = new MutationObserver((records) => {
    if (records.some(touchesStylesheets)) syncStylesheets(document, target, clones);
  });
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const htmlObserver = new MutationObserver(syncHtml);
  htmlObserver.observe(document.documentElement, { attributes: true });
  const bodyObserver = new MutationObserver(syncBodyClass);
  bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });

  // Constructed sheets cannot be adopted by another document, so the popout keeps its own copy.
  const themeSheet = new (popout as Window & typeof globalThis).CSSStyleSheet();
  target.adoptedStyleSheets = [themeSheet];
  const stopTheme = subscribeThemeCss((css) => themeSheet.replaceSync(css));

  const root = target.createElement("div");
  root.className = "flex h-dvh flex-col overflow-hidden bg-sidebar text-sidebar-foreground";
  target.body.replaceChildren(root);
  return {
    root,
    dispose: () => {
      headObserver.disconnect();
      htmlObserver.disconnect();
      bodyObserver.disconnect();
      stopTheme();
    },
  };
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
    dispatchForwardedKey(() => window.dispatchEvent(forwarded));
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

function release() {
  teardown?.();
  teardown = null;
  publish(DOCKED);
}

function settleDocked() {
  release();
  for (const listener of dockListeners) listener();
}

/** Runs each time the sidebar returns to the main window, however it was docked. */
export function onSidebarDocked(listener: () => void): () => void {
  dockListeners.add(listener);
  return () => {
    dockListeners.delete(listener);
  };
}

function stopForgetting() {
  cancelForget?.();
  cancelForget = null;
}

function forgetPoppedOutUnlessMainUnloads() {
  stopForgetting();
  const timer = setTimeout(() => {
    stopForgetting();
    rememberPoppedOut(false);
  }, CLOSED_BY_USER_DELAY_MS);
  window.addEventListener("pagehide", stopForgetting, { once: true });
  cancelForget = () => {
    clearTimeout(timer);
    window.removeEventListener("pagehide", stopForgetting);
  };
}

/** Opens the thread sidebar in its own window; returns false when the browser blocked it. */
export function popOutSidebar(): boolean {
  if (state.status === "popped") {
    if (!state.window.closed) {
      state.window.focus();
      return true;
    }
    release();
  }
  stopForgetting();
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
  // Neither a move nor a quit fires an event the popout sees, so these save its position too.
  const onPopoutBlur = () => saveBounds(popout);
  const onMainHide = () => {
    saveBounds(popout);
    release();
    popout.close();
  };
  // Menus open in the focused window, which a right-click alone does not make the popout.
  const focusOnContextMenu = () => popout.focus();
  popout.addEventListener("resize", onResize);
  popout.addEventListener("blur", onPopoutBlur);
  popout.addEventListener("pagehide", onPopoutHide);
  popout.addEventListener("contextmenu", focusOnContextMenu, true);
  window.addEventListener("pagehide", onMainHide);
  teardown = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    dispose();
    stopForwarding();
    popout.removeEventListener("resize", onResize);
    popout.removeEventListener("blur", onPopoutBlur);
    popout.removeEventListener("pagehide", onPopoutHide);
    popout.removeEventListener("contextmenu", focusOnContextMenu, true);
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
  stopForgetting();
  rememberPoppedOut(false);
  settleDocked();
  popout.close();
}

/** The popout's document while it has focus, for UI the app draws outside React. */
export function focusedSidebarPopoutDocument(): Document | null {
  if (state.status !== "popped") return null;
  return state.window.document.hasFocus() ? state.window.document : null;
}
