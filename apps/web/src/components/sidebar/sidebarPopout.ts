import { SIDEBAR_POPOUT_FRAME_NAME } from "@t3tools/contracts/ipc";
import { useLocation } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";
import { createContext, use } from "react";

import { isElectron } from "../../env";
import { isElement } from "../../lib/domRealm";
import { isEditableFocused } from "../../lib/editableFocus";
import { dispatchForwardedKey } from "../../lib/forwardedKeyScope";
import { noteWindowFocus } from "../../lib/windowFocusOrder";
import { getLocalStorageItem, writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { resetShortcutModifierState } from "../../shortcutModifierState";
import { readAppliedThemeCss, subscribeThemeCss } from "../../themeCss";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { SIDEBAR_MOBILE_QUERY } from "../ui/sidebarState";
import { toastManager } from "../ui/toast";
import {
  popoutKeyAction,
  readSidebarPopoutBounds,
  SIDEBAR_POPOUT_BOUNDS_STORAGE_KEY,
  SIDEBAR_POPOUT_OPEN_STORAGE_KEY,
  SidebarPopoutBounds,
  sidebarPopoutFeatures,
} from "./sidebarPopout.logic";
import {
  DOCKED,
  focusMainWindow,
  getSidebarPopoutState,
  markSidebarPopoutContextMenu,
  publishSidebarPopoutState,
} from "./sidebarPopoutState";

const BOUNDS_SAVE_DELAY_MS = 300;
const STYLESHEET_WAIT_MS = 2000;

let teardown: (() => void) | null = null;
let mountedHosts = 0;
const dockListeners = new Set<() => void>();

export const SidebarPopoutContext = createContext(false);

/** Whether this subtree renders in the popped-out sidebar window. */
export function useInSidebarPopout(): boolean {
  return use(SidebarPopoutContext);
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
    readSidebarPopoutBounds(popout, isElectron ? "outer" : "inner"),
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

function prepareDocument(popout: Window): {
  root: HTMLElement;
  /** Settles once the copied stylesheet links have loaded; null when there are none. */
  styled: Promise<void> | null;
  dispose: () => void;
} {
  const target = popout.document;
  const title = target.createElement("title");
  target.head.replaceChildren(title);
  void getMessages().then((m) => {
    title.textContent = m(msg("Threads"));
  });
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
  const syncTheme = () => themeSheet.replaceSync(readAppliedThemeCss());
  syncTheme();
  const stopTheme = subscribeThemeCss(syncTheme);

  const links = Array.from(clones.values()).filter((clone) =>
    clone.matches('link[href]:not([href=""]):not([disabled])'),
  );
  const styled =
    links.length === 0
      ? null
      : Promise.race([
          Promise.all(
            links.map(
              (link) =>
                new Promise<void>((resolve) => {
                  link.addEventListener("load", () => resolve(), { once: true });
                  link.addEventListener("error", () => resolve(), { once: true });
                }),
            ),
          ),
          // A link that never settles, such as one removed before it loaded, stops the wait here.
          new Promise<void>((resolve) => setTimeout(resolve, STYLESHEET_WAIT_MS)),
        ]).then(() => undefined);

  const root = target.createElement("div");
  root.className = "flex h-dvh flex-col overflow-hidden bg-sidebar text-sidebar-foreground";
  target.body.replaceChildren(root);
  return {
    root,
    styled,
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
    const action = popoutKeyAction({
      type: event.type,
      key: event.key,
      defaultPrevented: event.defaultPrevented,
      isComposing: event.isComposing,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      targetIsEditable: isEditableFocused(event.target),
    });
    if (action === null) return;
    if (action === "clear-selection") {
      const selection = useThreadSelectionStore.getState();
      if (selection.selectedThreadKeys.size === 0) return;
      event.preventDefault();
      selection.clearSelection();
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
    if (event.type === "keydown") focusMainWindow();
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
  publishSidebarPopoutState(DOCKED);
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

/** Opens the thread sidebar in its own window; returns false when the browser blocked it. */
export function popOutSidebar(): boolean {
  const state = getSidebarPopoutState();
  if (state.status === "popped") {
    if (!state.window.closed) {
      state.window.focus();
      return true;
    }
    release();
  }
  const popout = window.open(
    "",
    SIDEBAR_POPOUT_FRAME_NAME,
    sidebarPopoutFeatures(readSavedBounds()),
  );
  if (!popout) return false;

  const { root, styled, dispose } = prepareDocument(popout);
  const stopForwarding = forwardUnhandledKeys(popout);
  let boundsTimer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => saveBounds(popout), BOUNDS_SAVE_DELAY_MS);
  };
  // Main's own unload releases first, and a desktop quit destroys main before the popout, so its
  // realm is gone by then. This runs only when the user closed the popout or reloaded it.
  const onPopoutHide = () => {
    saveBounds(popout);
    resetShortcutModifierState();
    rememberPoppedOut(false);
    settleDocked();
    popout.close();
  };
  // Neither a move nor a quit fires an event the popout sees, so this saves its position too.
  // Modifiers forwarded from the popout would stay held, because the main window never blurs.
  const onPopoutBlur = () => {
    saveBounds(popout);
    resetShortcutModifierState();
  };
  const onMainHide = () => {
    saveBounds(popout);
    release();
    popout.close();
  };
  // A right-click alone does not focus its window, and keyboard-opened menus go to the focused one.
  const focusOnContextMenu = () => {
    markSidebarPopoutContextMenu(popout.document);
    popout.focus();
  };
  const focusMainOnContextMenu = () => {
    markSidebarPopoutContextMenu("main");
    // Plain focus: a right-click on the main window in the background must not activate the app.
    window.focus();
  };
  const onPopoutFocus = () => noteWindowFocus(popout);
  onPopoutFocus();
  popout.addEventListener("focus", onPopoutFocus);
  popout.addEventListener("resize", onResize);
  popout.addEventListener("blur", onPopoutBlur);
  popout.addEventListener("pagehide", onPopoutHide);
  popout.addEventListener("contextmenu", focusOnContextMenu, true);
  window.addEventListener("contextmenu", focusMainOnContextMenu, true);
  window.addEventListener("pagehide", onMainHide);
  teardown = () => {
    if (boundsTimer !== null) clearTimeout(boundsTimer);
    dispose();
    stopForwarding();
    popout.removeEventListener("focus", onPopoutFocus);
    popout.removeEventListener("resize", onResize);
    popout.removeEventListener("blur", onPopoutBlur);
    popout.removeEventListener("pagehide", onPopoutHide);
    popout.removeEventListener("contextmenu", focusOnContextMenu, true);
    window.removeEventListener("contextmenu", focusMainOnContextMenu, true);
    window.removeEventListener("pagehide", onMainHide);
  };
  rememberPoppedOut(true);
  const popped = { status: "popped", window: popout, root, styled: styled === null } as const;
  publishSidebarPopoutState(popped);
  // The sidebar renders once its copied stylesheets load. Rendered unstyled, Input's 5000000s
  // background transition would keep the browser's white, and rows moving as the CSS lands would
  // read to the shift guard as a shift under the pointer.
  void styled?.then(() => {
    if (getSidebarPopoutState() === popped) publishSidebarPopoutState({ ...popped, styled: true });
  });
  return true;
}

/** Pops the sidebar out, telling the user when the browser blocked the window. */
export function requestSidebarPopout(): void {
  if (popOutSidebar()) return;
  void getMessages().then((m) =>
    toastManager.add({
      type: "error",
      title: m(msg("Could not pop out the sidebar")),
      description: m(msg("Allow pop-ups for this site, then try again.")),
    }),
  );
}

/** Returns the sidebar to the main window and closes the popout. */
export function dockSidebar(): void {
  const state = getSidebarPopoutState();
  if (state.status !== "popped") return;
  const popout = state.window;
  saveBounds(popout);
  rememberPoppedOut(false);
  settleDocked();
  popout.close();
}

/**
 * Marks a shell that renders the popout, returning its unmount cleanup. When the last one goes,
 * such as on sign-out, the popout closes and still reopens next launch. The check waits a
 * microtask so a StrictMode remount or a layout swapped in the same commit keeps it.
 */
export function retainSidebarPopoutHost(): () => void {
  mountedHosts += 1;
  return () => {
    mountedHosts -= 1;
    queueMicrotask(() => {
      const state = getSidebarPopoutState();
      if (mountedHosts > 0 || state.status !== "popped") return;
      saveBounds(state.window);
      release();
      state.window.close();
    });
  };
}
