import { SIDEBAR_HOVER_CARD_FRAME_NAME } from "@t3tools/contracts";

import type { SharedTooltipOutsideHost } from "../ui/shared-tooltip";
import { prepareDocument } from "./sidebarPopout";

let card: { window: Window; root: HTMLElement; dispose: () => void } | null = null;

/** The desktop window that shows the popout's hover card beside the popout, opened on first use. */
export function sidebarHoverCardHost(trigger: HTMLElement): SharedTooltipOutsideHost | null {
  const bridge = window.desktopBridge;
  if (!bridge?.placeSidebarHoverCard) return null;
  if (card === null || card.window.closed) {
    const opened = window.open("", SIDEBAR_HOVER_CARD_FRAME_NAME, "width=480,height=640");
    if (!opened) return null;
    const { root, dispose } = prepareDocument(opened, "text-popover-foreground");
    // The window is transparent, so only the card itself paints.
    const clear = opened.document.createElement("style");
    clear.textContent = "html, body { background: transparent !important; overflow: hidden; }";
    opened.document.head.append(clear);
    card = { window: opened, root, dispose };
  }
  const place = bridge.placeSidebarHoverCard;
  return {
    root: card.root,
    show: (size) => {
      const row = trigger.getBoundingClientRect();
      void place({
        row: { x: row.x, y: row.y, width: row.width, height: row.height },
        width: size.width,
        height: size.height,
      }).catch(() => undefined);
    },
    hide: () => void place(null).catch(() => undefined),
  };
}

export function closeSidebarHoverCardWindow(): void {
  if (card === null) return;
  card.dispose();
  if (!card.window.closed) card.window.close();
  card = null;
}
