import { useGT } from "gt-react";
import { useEffect, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { isElectron } from "../../env";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import ThreadSidebar from "../Sidebar";
import { PortalContainerContext } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { Sidebar } from "../ui/sidebar";
import type { SidebarRouteReveal } from "./routeReveal";
import {
  dockSidebar,
  popOutSidebar,
  retainSidebarPopoutHost,
  SidebarPopoutContext,
  wasSidebarPoppedOut,
} from "./sidebarPopout";
import { DOCKED, useSidebarPopoutState, type SidebarPopoutState } from "./sidebarPopoutState";

// Only desktop restores it: a browser blocks a window opened without a click.
let restoreAttempted = false;

/**
 * Renders the thread sidebar into its popout window while it is popped. Mounted inside the
 * main SidebarProvider, so it shares the router, stores and sidebar context with the app.
 */
export function SidebarPopoutPortal({
  popout,
  routeReveal,
  panelAnimationDurationMs,
  panelAnimationsActive,
}: {
  popout: Extract<SidebarPopoutState, { status: "popped" }>;
  routeReveal: SidebarRouteReveal;
  panelAnimationDurationMs: number;
  panelAnimationsActive: boolean;
}) {
  const gt = useGT();
  const style = { "--panel-animation-duration": `${panelAnimationDurationMs}ms` } as CSSProperties;
  if (!popout.styled) return null;
  return createPortal(
    <SidebarPopoutContext value={true}>
      <PortalContainerContext value={popout.root}>
        <SharedTooltipProvider>
          <div
            className="flex min-h-0 flex-1 flex-col"
            data-panel-animations={panelAnimationsActive ? "true" : "false"}
            style={style}
          >
            <Sidebar
              collapsible="none"
              className="h-full w-full"
              data-app-sidebar=""
              role="navigation"
              aria-label={gt`Threads`}
            >
              <ThreadSidebar routeReveal={routeReveal} />
            </Sidebar>
          </div>
          {/* Confirmations asked from here; docking cancels any still open. */}
          <OwnerWindowContext value={popout.window}>
            <ConfirmDialogHost />
          </OwnerWindowContext>
        </SharedTooltipProvider>
      </PortalContainerContext>
    </SidebarPopoutContext>,
    popout.root,
  );
}

/**
 * The popout's state while the shell has a sidebar, which reopens once on desktop when the last
 * session ended popped out. A shell without one docks it, so the way back stays in reach. A narrow
 * main window keeps it popped out: only the entry points hide at that width.
 */
export function useRestoredSidebarPopout(showSidebar: boolean): SidebarPopoutState {
  const popout = useSidebarPopoutState();
  const popped = popout.status === "popped";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popout window, an external system, when no shell is left to render into it
  useEffect(retainSidebarPopoutHost, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and closes the popout window, an external system
  useEffect(() => {
    if (!showSidebar) {
      if (popped) dockSidebar();
      return;
    }
    if (!isElectron || restoreAttempted) return;
    restoreAttempted = true;
    if (wasSidebarPoppedOut()) popOutSidebar();
  }, [showSidebar, popped]);
  return showSidebar ? popout : DOCKED;
}
