import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { SidebarProvider } from "../ui/sidebar";
import { SIDEBAR_POPOUT_OPEN_STORAGE_KEY } from "./sidebarPopout.logic";
import { dockSidebar, popOutSidebar } from "./sidebarPopout";
import { SidebarPopoutPortal } from "./SidebarPopoutPortal";
import { getSidebarPopoutState, useSidebarPopoutState } from "./sidebarPopoutState";

// Stands in for the search field: Input's autofill workaround keeps whatever background it
// first rendered with, so rendered before its stylesheet it stays the browser's white.
vi.mock("../Sidebar", () => ({
  default: () => (
    <input
      aria-label="Search threads"
      data-popout-probe=""
      style={{ transition: "background-color 5000000s" }}
    />
  ),
}));

function PopoutHost() {
  const popout = useSidebarPopoutState();
  if (popout.status !== "popped") return null;
  return (
    <SidebarPopoutPortal
      popout={popout}
      routeReveal={{ observedKey: null, pendingKey: null }}
      panelAnimationDurationMs={0}
      panelAnimationsActive={false}
    />
  );
}

it("renders the popout sidebar once its stylesheet has loaded", async () => {
  const css = new Blob(["[data-popout-probe] { background-color: rgb(1, 2, 3); }"], {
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
  await using _screen = await render(
    <SidebarProvider>
      <PopoutHost />
    </SidebarProvider>,
  );

  await act(() => {
    flushSync(() => expect(popOutSidebar()).toBe(true));
    const popped = getSidebarPopoutState();
    if (popped.status !== "popped") return;
    // A test window paints no frames, so this styles what a real one would paint before the
    // copied stylesheet loads.
    for (const element of popped.root.querySelectorAll("*")) {
      void popped.window.getComputedStyle(element).backgroundColor;
    }
  });
  using _popout = {
    [Symbol.dispose]: () => {
      dockSidebar();
      removeLocalStorageItem(SIDEBAR_POPOUT_OPEN_STORAGE_KEY);
    },
  };
  const state = getSidebarPopoutState();
  if (state.status !== "popped") throw new Error("sidebar is not popped out");

  await vi.waitFor(() => expect(state.root.querySelector("input")).not.toBeNull());
  const input = state.root.querySelector("input");
  expect(input && state.window.getComputedStyle(input).backgroundColor).toBe("rgb(1, 2, 3)");
});
