import { useGT } from "gt-react";
import { useEffect, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import ThreadSidebar from "../Sidebar";
import { PortalContainerProvider } from "../ui/portal-container";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { Sidebar } from "../ui/sidebar";
import type { SidebarRouteReveal } from "./routeReveal";
import {
  popOutSidebar,
  SidebarPopoutContext,
  useSidebarPopoutState,
  wasSidebarPoppedOut,
  type SidebarPopoutState,
} from "./sidebarPopout";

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
  const style = {
    "--workspace-titlebar-content-left":
      "calc(var(--workspace-controls-left) + var(--workspace-titlebar-control-size) + var(--workspace-titlebar-control-gap))",
    "--panel-animation-duration": `${panelAnimationDurationMs}ms`,
  } as CSSProperties;
  return createPortal(
    <SidebarPopoutContext value={true}>
      <PortalContainerProvider value={popout.root}>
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
              {...workspaceAreaProps("sidebar", 0, gt("Threads"))}
              role="navigation"
              aria-label={gt("Threads")}
            >
              <ThreadSidebar routeReveal={routeReveal} />
            </Sidebar>
          </div>
        </SharedTooltipProvider>
      </PortalContainerProvider>
    </SidebarPopoutContext>,
    popout.root,
  );
}

/** The popout's state, reopening it once on desktop when the last session ended popped out. */
export function useRestoredSidebarPopout(enabled: boolean): SidebarPopoutState {
  const popout = useSidebarPopoutState();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the popout window, an external system, once per app launch
  useEffect(() => {
    if (!enabled || !isElectron || restoreAttempted) return;
    restoreAttempted = true;
    if (wasSidebarPoppedOut()) popOutSidebar();
  }, [enabled]);
  return popout;
}
