import { describe, expect, it } from "vite-plus/test";

import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { SIDEBAR_POPOUT_OPEN_STORAGE_KEY } from "./sidebarPopout.logic";
import {
  dockSidebar,
  getSidebarPopoutState,
  popOutSidebar,
  wasSidebarPoppedOut,
} from "./sidebarPopout";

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
  });

  it("closes the popout when the main window unloads, and reopens it next launch", () => {
    using popout = popOut();

    window.dispatchEvent(new PageTransitionEvent("pagehide"));

    expect(getSidebarPopoutState().status).toBe("docked");
    expect(popout.window.closed).toBe(true);
    expect(wasSidebarPoppedOut()).toBe(true);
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
});
