import { SIDEBAR_POPOUT_MIN_SIZE } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";

export const SidebarPopoutBounds = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
});
export type SidebarPopoutBounds = typeof SidebarPopoutBounds.Type;

export const SIDEBAR_POPOUT_BOUNDS_STORAGE_KEY = "t3code:sidebar-popout-bounds";
export const SIDEBAR_POPOUT_OPEN_STORAGE_KEY = "t3code:sidebar-popout-open";

const DEFAULT_SIZE = { width: 360, height: 900 } as const;

/** `window.open` features for the popout: the last bounds it had, or a tall narrow default. */
export function sidebarPopoutFeatures(bounds: SidebarPopoutBounds | null): string {
  const size = bounds
    ? {
        width: Math.max(SIDEBAR_POPOUT_MIN_SIZE.width, Math.round(bounds.width)),
        height: Math.max(SIDEBAR_POPOUT_MIN_SIZE.height, Math.round(bounds.height)),
      }
    : DEFAULT_SIZE;
  const features = ["popup", `width=${size.width}`, `height=${size.height}`];
  if (bounds) features.push(`left=${Math.round(bounds.x)}`, `top=${Math.round(bounds.y)}`);
  return features.join(",");
}

/**
 * Bounds in the units `window.open` features take back. Browsers size the content, but Electron
 * sizes the outer window, and its inner size also shrinks with page zoom.
 */
export function readSidebarPopoutBounds(
  popout: Pick<
    Window,
    "screenX" | "screenY" | "innerWidth" | "innerHeight" | "outerWidth" | "outerHeight"
  >,
  size: "inner" | "outer",
): SidebarPopoutBounds {
  return {
    x: popout.screenX,
    y: popout.screenY,
    width: size === "outer" ? popout.outerWidth : popout.innerWidth,
    height: size === "outer" ? popout.outerHeight : popout.innerHeight,
  };
}

const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

/**
 * App shortcuts listen on the main window, so the popout hands them the keys nothing in it
 * used. Plain typing stays in the popout. Escape stays too, since main has its own Escape
 * handlers, but it still clears a thread selection made in the popout.
 */
export function popoutKeyAction(event: {
  readonly type: string;
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly isComposing: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly targetIsEditable: boolean;
}): "forward" | "clear-selection" | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.type === "keyup") return MODIFIER_KEYS.has(event.key) ? "forward" : null;
  if (event.targetIsEditable) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || /^F\d{1,2}$/.test(event.key)) {
    return "forward";
  }
  return event.key === "Escape" ? "clear-selection" : null;
}
