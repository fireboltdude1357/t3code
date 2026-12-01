import { useGT } from "gt-react";
import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { isElectron } from "../../env";
import ThreadSidebar from "../Sidebar";
import {
  HOVER_CARD_VARIANT_KEY,
  HOVER_CARD_VARIANTS,
  readHoverCardVariant,
} from "../ThreadHoverCard";
import { PortalContainerProvider } from "../ui/portal-container";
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
              role="navigation"
              aria-label={gt("Threads")}
            >
              <ThreadSidebar routeReveal={routeReveal} />
            </Sidebar>
            {import.meta.env.DEV ? <HoverCardVariantSwitcher /> : null}
          </div>
        </SharedTooltipProvider>
      </PortalContainerProvider>
    </SidebarPopoutContext>,
    popout.root,
  );
}

// PROTOTYPE: flips the hover card variant in the popout.
function HoverCardVariantSwitcher() {
  const [variant, setVariant] = useState(readHoverCardVariant);
  return (
    <div
      data-hover-card-switcher=""
      className="fixed right-2 bottom-12 z-50 flex gap-0.5 rounded-md border border-border bg-popover p-0.5 text-[11px] shadow"
    >
      {HOVER_CARD_VARIANTS.map((option) => (
        <button
          key={option}
          type="button"
          data-variant={option}
          className={
            option === variant
              ? "rounded bg-accent px-1.5 py-0.5 text-foreground"
              : "rounded px-1.5 py-0.5 text-muted-foreground"
          }
          onClick={() => {
            window.localStorage.setItem(HOVER_CARD_VARIANT_KEY, option);
            setVariant(option);
          }}
        >
          {option}
        </button>
      ))}
    </div>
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
