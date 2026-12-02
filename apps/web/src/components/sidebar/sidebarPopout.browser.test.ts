import type { DesktopBridge } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { dispatchCommandPalette, useCommandPaletteStore } from "../../commandPaletteStore";
import { fakeTimers } from "../../../test/render";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { isEditableFocused } from "../../lib/editableFocus";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { shortcutModifierStore } from "../../shortcutModifierState";
import { applyThemeCss } from "../../themeCss";
import { SIDEBAR_POPOUT_OPEN_STORAGE_KEY } from "./sidebarPopout.logic";
import {
  dockSidebar,
  onSidebarDocked,
  popOutSidebar,
  retainSidebarPopoutHost,
  wasSidebarPoppedOut,
} from "./sidebarPopout";
import {
  focusedSidebarPopoutRoot,
  getSidebarPopoutState,
  sidebarPopoutMenuDocument,
} from "./sidebarPopoutState";
import { dispatchForwardedKey } from "../../lib/forwardedKeyScope";

const mutationsDelivered = () => new Promise<void>((resolve) => queueMicrotask(resolve));

function popOut() {
  expect(popOutSidebar()).toBe(true);
  const state = getSidebarPopoutState();
  if (state.status !== "popped") throw new Error("sidebar is not popped out");
  return {
    window: state.window,
    root: state.root,
    [Symbol.dispose]: () => {
      dockSidebar();
      removeLocalStorageItem(SIDEBAR_POPOUT_OPEN_STORAGE_KEY);
    },
  };
}

function mainStyle(css: string) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return { element: style, [Symbol.dispose]: () => style.remove() };
}

describe("sidebar popout", () => {
  it("styles the popout like the main window and follows later changes", async () => {
    using style = mainStyle(".popout-probe { color: rgb(1, 2, 3); }");
    document.documentElement.classList.add("popout-test-theme");
    using _theme = {
      [Symbol.dispose]: () => document.documentElement.classList.remove("popout-test-theme"),
    };

    using popout = popOut();
    expect(popout.root.ownerDocument).toBe(popout.window.document);
    const html = popout.window.document.documentElement;
    expect(html.classList.contains("popout-test-theme")).toBe(true);
    const probe = popout.window.document.createElement("span");
    probe.className = "popout-probe";
    popout.root.append(probe);
    expect(popout.window.getComputedStyle(probe).color).toBe("rgb(1, 2, 3)");

    style.element.textContent = ".popout-probe { color: rgb(4, 5, 6); }";
    document.documentElement.classList.remove("popout-test-theme");
    await mutationsDelivered();

    expect(popout.window.getComputedStyle(probe).color).toBe("rgb(4, 5, 6)");
    expect(html.classList.contains("popout-test-theme")).toBe(false);
  });

  it("styles inputs with a long background transition once the stylesheet links load", async () => {
    const css = new Blob([".popout-late { background-color: rgb(1, 2, 3); }"], {
      type: "text/css",
    });
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = URL.createObjectURL(css);
    await new Promise((resolve) => {
      link.addEventListener("load", resolve, { once: true });
      document.head.append(link);
    });
    using _link = {
      [Symbol.dispose]: () => {
        link.remove();
        URL.revokeObjectURL(link.href);
      },
    };

    using popout = popOut();
    const clone = Array.from(
      popout.window.document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
    ).find((candidate) => candidate.href === link.href);
    expect(clone?.sheet).toBeNull();
    expect(getSidebarPopoutState()).toMatchObject({ styled: false });

    await vi.waitFor(() => expect(getSidebarPopoutState()).toMatchObject({ styled: true }));
    // What the sidebar renders then, with Input's autofill workaround, which would hold an
    // unstyled white background for good.
    const input = popout.window.document.createElement("input");
    input.className = "popout-late";
    input.style.transition = "background-color 5000000s";
    popout.root.append(input);

    expect(clone?.sheet).not.toBeNull();
    expect(popout.window.getComputedStyle(input).backgroundColor).toBe("rgb(1, 2, 3)");
  });

  it("renders the sidebar anyway when a stylesheet link never settles", async () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = URL.createObjectURL(new Blob([""], { type: "text/css" }));
    document.head.append(link);
    using _link = { [Symbol.dispose]: () => URL.revokeObjectURL(link.href) };
    using _timers = fakeTimers();

    using _popout = popOut();
    // Its clone goes too, before it loaded, so it never fires load or error.
    link.remove();
    await mutationsDelivered();
    expect(getSidebarPopoutState()).toMatchObject({ styled: false });

    await vi.advanceTimersByTimeAsync(2000);
    expect(getSidebarPopoutState()).toMatchObject({ styled: true });
  });

  it("mirrors the body class but not the main body's transient styles", async () => {
    using popout = popOut();
    const body = popout.window.document.body;
    document.body.classList.add("popout-test-body");
    document.body.style.cursor = "col-resize";
    using _body = {
      [Symbol.dispose]: () => {
        document.body.classList.remove("popout-test-body");
        document.body.style.cursor = "";
      },
    };
    body.style.overflow = "hidden";
    await mutationsDelivered();

    expect(body.classList.contains("popout-test-body")).toBe(true);
    expect(body.style.cursor).toBe("");
    expect(body.style.overflow).toBe("hidden");
  });

  it("applies the theme editor's CSS in the popout and follows its changes", () => {
    using _css = { [Symbol.dispose]: () => applyThemeCss(undefined) };
    applyThemeCss(".popout-theme-probe { color: rgb(7, 8, 9); }");
    using popout = popOut();
    const probe = popout.window.document.createElement("span");
    probe.className = "popout-theme-probe";
    popout.root.append(probe);
    expect(popout.window.getComputedStyle(probe).color).toBe("rgb(7, 8, 9)");

    applyThemeCss(".popout-theme-probe { color: rgb(9, 8, 7); }");
    expect(popout.window.getComputedStyle(probe).color).toBe("rgb(9, 8, 7)");
  });

  it("docks from the main window and from the popout closing", () => {
    {
      using popout = popOut();
      expect(wasSidebarPoppedOut()).toBe(true);

      dockSidebar();
      expect(getSidebarPopoutState().status).toBe("docked");
      expect(popout.window.closed).toBe(true);
      expect(wasSidebarPoppedOut()).toBe(false);
    }

    using popout = popOut();
    popout.window.dispatchEvent(new PageTransitionEvent("pagehide"));
    expect(getSidebarPopoutState().status).toBe("docked");
    expect(wasSidebarPoppedOut()).toBe(false);
    // A reloaded popout would otherwise stay open and blank.
    expect(popout.window.closed).toBe(true);
  });

  it("closes the popout when the main window unloads, and reopens it next launch", () => {
    using popout = popOut();
    const docked = vi.fn();
    using _listener = { [Symbol.dispose]: onSidebarDocked(docked) };

    window.dispatchEvent(new PageTransitionEvent("pagehide"));

    expect(getSidebarPopoutState().status).toBe("docked");
    expect(popout.window.closed).toBe(true);
    expect(wasSidebarPoppedOut()).toBe(true);
    expect(docked).not.toHaveBeenCalled();
  });

  it("closes the popout but reopens it next launch when the last shell unmounts", async () => {
    using popout = popOut();
    const release = retainSidebarPopoutHost();

    release();
    const remounted = retainSidebarPopoutHost();
    await mutationsDelivered();
    expect(getSidebarPopoutState().status).toBe("popped");

    remounted();
    await mutationsDelivered();
    expect(getSidebarPopoutState().status).toBe("docked");
    expect(popout.window.closed).toBe(true);
    expect(wasSidebarPoppedOut()).toBe(true);
  });

  it("opens a menu in whichever window was right-clicked last", () => {
    using popout = popOut();
    const rightClick = () => new MouseEvent("contextmenu", { bubbles: true, cancelable: true });

    popout.window.document.body.dispatchEvent(rightClick());
    expect(sidebarPopoutMenuDocument()).toBe(popout.window.document);

    document.body.dispatchEvent(rightClick());
    expect(sidebarPopoutMenuDocument()).toBeNull();
  });

  it("moves focus to the main window when the palette opens from the popout", () => {
    using popout = popOut();
    using _palette = {
      [Symbol.dispose]: () => dispatchCommandPalette({ _tag: "SetOpen", open: false }),
    };
    vi.spyOn(popout.window.document, "hasFocus").mockReturnValue(true);
    const focusMain = vi.spyOn(window, "focus");
    using _focus = { [Symbol.dispose]: () => focusMain.mockRestore() };

    dispatchCommandPalette({ _tag: "OpenAddProject" });

    expect(useCommandPaletteStore.getState().open).toBe(true);
    expect(focusMain).toHaveBeenCalledOnce();
  });

  it("clears modifiers held in the popout once it loses focus", () => {
    using popout = popOut();
    using _tracking = { [Symbol.dispose]: shortcutModifierStore.subscribe(() => {}) };
    popout.window.document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Meta", metaKey: true, bubbles: true, cancelable: true }),
    );
    expect(shortcutModifierStore.getSnapshot().metaKey).toBe(true);

    popout.window.dispatchEvent(new FocusEvent("blur"));

    expect(shortcutModifierStore.getSnapshot().metaKey).toBe(false);
  });

  it("hands app shortcuts typed in the popout to the main window", () => {
    using popout = popOut();
    const received: string[] = [];
    const onKeyDown = (event: KeyboardEvent) => {
      received.push(event.key);
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    using _listener = {
      [Symbol.dispose]: () => window.removeEventListener("keydown", onKeyDown),
    };

    const typed = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
    const shortcut = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    popout.window.document.body.dispatchEvent(typed);
    popout.window.document.body.dispatchEvent(shortcut);

    expect(received).toEqual(["k"]);
    expect(shortcut.defaultPrevented).toBe(true);
  });

  it("opens a dialog from a forwarded shortcut in the main window", () => {
    using popout = popOut();
    vi.spyOn(popout.window.document, "hasFocus").mockReturnValue(true);
    let forwardedRoot: HTMLElement | null | undefined;

    dispatchForwardedKey(() => {
      forwardedRoot = focusedSidebarPopoutRoot();
    });

    expect(forwardedRoot).toBeNull();
    expect(focusedSidebarPopoutRoot()).toBe(popout.root);
  });

  it("has the desktop app focus the main window after a shortcut it handled", () => {
    using popout = popOut();
    const revealWindow = vi.fn(() => Promise.resolve());
    const focusMain = vi.spyOn(window, "focus");
    window.desktopBridge = { revealWindow } as unknown as DesktopBridge;
    using _desktop = {
      [Symbol.dispose]: () => {
        delete window.desktopBridge;
        focusMain.mockRestore();
      },
    };
    const handle = (event: KeyboardEvent) => {
      if (event.key === "o") event.preventDefault();
    };
    window.addEventListener("keydown", handle);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("keydown", handle) };

    const press = (key: string) =>
      popout.window.document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    press("y");
    expect(revealWindow, "the main window ignored the shortcut").not.toHaveBeenCalled();
    press("o");
    expect(revealWindow).toHaveBeenCalledOnce();
    expect(focusMain).not.toHaveBeenCalled();
  });

  it("does not let a forwarded shortcut read the main window's stale focus", () => {
    const owner = document.createElement("div");
    owner.dataset.terminalOwner = "drawer";
    const input = document.createElement("textarea");
    owner.append(input);
    document.body.append(owner);
    using _owner = { [Symbol.dispose]: () => owner.remove() };
    input.focus();
    using popout = popOut();
    const seen: Array<{ terminal: boolean; editable: boolean }> = [];
    const onKeyDown = (event: KeyboardEvent) => {
      seen.push({ terminal: isTerminalFocused(), editable: isEditableFocused() });
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    using _listener = {
      [Symbol.dispose]: () => window.removeEventListener("keydown", onKeyDown),
    };

    popout.window.document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true, cancelable: true }),
    );

    expect(seen).toEqual([{ terminal: false, editable: false }]);
    expect(document.activeElement).toBe(input);
    expect(isTerminalFocused()).toBe(true);
  });
});
