import { getSidebarPopoutState } from "../components/sidebar/sidebarPopoutState";
import { useThreadPopoutStore } from "../threadPopoutStore";
import { browserZoomFactor } from "./browserZoomFactor";
import { isWindowInView } from "./documentActivity";
import { windowFocusRank } from "./windowFocusOrder";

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

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Where the viewport lies on the screen. Screen positions ignore the page zoom. */
function viewportOnScreen(view: Window) {
  // Every window of the desktop app has the same zoom.
  const zoom = window.desktopBridge?.getWindowZoomFactor() ?? browserZoomFactor(view);
  const border = (view.outerWidth - view.innerWidth * zoom) / 2;
  return {
    zoom,
    left: view.screenX + border,
    // The rest of the height is the title bar, and a browser's toolbar.
    top: view.screenY + view.outerHeight - view.innerHeight * zoom - border,
  };
}

function appWindowsInView(): ReadonlyArray<AppWindow> {
  const sidebar = getSidebarPopoutState();
  const threads = useThreadPopoutStore.getState().popouts.filter((popout) => !popout.isMinimized());
  return [
    ...(isWindowInView(window) ? [{ view: window, container: document.body }] : []),
    ...(sidebar.status === "popped" ? [{ view: sidebar.window, container: sidebar.root }] : []),
    ...threads.map((popout) => ({ view: popout.window, container: popout.popups })),
  ];
}

/** A browser cannot tell X11 from Wayland, where every position is made up. */
export const windowPositionsKnown = (): boolean =>
  window.desktopBridge
    ? window.desktopBridge.getWindowPositionsKnown?.() === true
    : !/linux/i.test(navigator.platform);

const inViewport = (view: Window, { x, y }: Point) =>
  x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight;

const inFrame = (view: Window, { x, y }: Point) =>
  x >= view.screenX &&
  y >= view.screenY &&
  x < view.screenX + view.outerWidth &&
  y < view.screenY + view.outerHeight;

/**
 * The other app window under a point of `from`'s viewport. A press that leaves its window keeps
 * reporting there, with points past its edges. Null inside `from`, which the press put in front.
 */
export function otherAppWindowAtPoint(from: Window, point: Point): AppWindowPoint | null {
  if (inViewport(from, point)) return null;
  const others = appWindowsInView().filter(({ view }) => view !== from);
  if (others.length === 0 || !windowPositionsKnown()) return null;
  const source = viewportOnScreen(from);
  const screen = {
    x: source.left + point.x * source.zoom,
    y: source.top + point.y * source.zoom,
  };
  if (inFrame(from, screen)) return null;
  const front = others
    .filter(({ view }) => inFrame(view, screen))
    .sort((a, b) => windowFocusRank(a.view) - windowFocusRank(b.view))[0];
  if (!front) return null;
  const { zoom, left, top } = viewportOnScreen(front.view);
  return { ...front, x: (screen.x - left) / zoom, y: (screen.y - top) / zoom };
}

/** The app window under the point, or `from` itself when no other one is. */
export function appWindowAtPoint(from: Window, point: Point): AppWindowPoint {
  const container =
    appWindowsInView().find(({ view }) => view === from)?.container ?? from.document.body;
  return otherAppWindowAtPoint(from, point) ?? { view: from, container, x: point.x, y: point.y };
}
