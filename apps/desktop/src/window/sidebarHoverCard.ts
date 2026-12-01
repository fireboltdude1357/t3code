import * as Electron from "electron";

import type { SidebarHoverCardPlacement } from "@t3tools/contracts";

const cards = new WeakSet<Electron.BrowserWindow>();
// Room between the popout's edge and the card.
const GAP = 6;

export function markSidebarHoverCard(card: Electron.BrowserWindow): void {
  cards.add(card);
}

export function sidebarHoverCardOf(popout: Electron.BrowserWindow): Electron.BrowserWindow | null {
  return popout.getChildWindows().find((child) => cards.has(child) && !child.isDestroyed()) ?? null;
}

/** Window options for the card: a borderless, unfocusable child that floats beside the popout. */
export function sidebarHoverCardWindowOptions(
  popout: Electron.BrowserWindow,
): Electron.BrowserWindowConstructorOptions {
  return {
    parent: popout,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    roundedCorners: true,
    ...(process.platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  };
}

/** Puts the card beside the popout, level with `row`: right of it, else left, else over it. */
export function placeSidebarHoverCard(
  popout: Electron.BrowserWindow,
  card: Electron.BrowserWindow,
  placement: SidebarHoverCardPlacement | null,
): void {
  if (placement === null) {
    card.hide();
    return;
  }
  const zoom = popout.webContents.getZoomFactor();
  card.webContents.setZoomFactor(zoom);
  const outer = popout.getBounds();
  const content = popout.getContentBounds();
  const area = Electron.screen.getDisplayMatching(outer).workArea;
  const width = Math.ceil(placement.width * zoom);
  const height = Math.ceil(placement.height * zoom);
  const right = outer.x + outer.width + GAP;
  const left = outer.x - GAP - width;
  const x =
    right + width <= area.x + area.width
      ? right
      : left >= area.x
        ? left
        : area.x + area.width - width;
  const rowTop = content.y + Math.round(placement.row.y * zoom);
  const y = Math.max(area.y, Math.min(rowTop, area.y + area.height - height));
  card.setBounds({ x, y, width, height });
  if (!card.isVisible()) card.showInactive();
}
