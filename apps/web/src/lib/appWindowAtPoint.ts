import { getSidebarPopoutState } from "../components/sidebar/sidebarPopoutState";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { isWindowInView } from "./documentActivity";

interface AppWindow {
  readonly view: Window;
  /** Where a layer over the whole window mounts. */
  readonly container: HTMLElement;
}

export interface AppWindowPoint extends AppWindow {
  /** In `view`'s own viewport. */
  readonly x: number;
  readonly y: number;
}

/** Where the viewport lies on the screen. Screen positions ignore the page zoom. */
function viewportOnScreen(view: Window) {
  // Every window of the desktop app has the same zoom. A browser's page fills its window's width.
  const zoom = window.desktopBridge?.getWindowZoomFactor() ?? view.outerWidth / view.innerWidth;
  const border = (view.outerWidth - view.innerWidth * zoom) / 2;
  return {
    zoom,
    left: view.screenX + border,
    // The rest of the height is the title bar, and a browser's toolbar.
    top: view.screenY + view.outerHeight - view.innerHeight * zoom - border,
  };
}

function otherWindowsFrontFirst(from: Window): ReadonlyArray<AppWindow> {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  const main = isWindowInView(window) ? [{ view: window, container: document.body }] : [];
  const threads = popouts
    .filter((popout) => !popout.isMinimized())
    .map((popout) => ({ view: popout.window, container: popout.popups }))
    .toReversed();
  const windows = workingKey === null ? [...main, ...threads] : [...threads, ...main];
  return windows.filter(({ view }) => view !== from);
}

/** A browser cannot tell X11 from Wayland, where every position is made up. */
const positionsKnown = () =>
  window.desktopBridge
    ? window.desktopBridge.getWindowPositionsKnown?.() === true
    : !/linux/i.test(navigator.platform);

const contains = (view: Window, x: number, y: number) =>
  x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight;

/**
 * The other app window under a point of `from`'s viewport. A press that leaves its window keeps
 * reporting there, with points past its edges. Null inside `from`, which the press put in front.
 */
export function otherAppWindowAtPoint(
  from: Window,
  point: { readonly x: number; readonly y: number },
): AppWindowPoint | null {
  if (contains(from, point.x, point.y)) return null;
  const others = otherWindowsFrontFirst(from);
  if (others.length === 0 || !positionsKnown()) return null;
  const source = viewportOnScreen(from);
  for (const other of others) {
    const target = viewportOnScreen(other.view);
    const x = (source.left + point.x * source.zoom - target.left) / target.zoom;
    const y = (source.top + point.y * source.zoom - target.top) / target.zoom;
    if (contains(other.view, x, y)) return { ...other, x, y };
  }
  return null;
}

/** The app window under the point, or `from` itself when no other one is. */
export function appWindowAtPoint(
  from: Window,
  point: { readonly x: number; readonly y: number },
): AppWindowPoint {
  const other = otherAppWindowAtPoint(from, point);
  if (other) return other;
  const sidebar = getSidebarPopoutState();
  const container =
    sidebar.status === "popped" && sidebar.window === from ? sidebar.root : from.document.body;
  return { view: from, container, x: point.x, y: point.y };
}
