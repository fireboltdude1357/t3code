import {
  cloneElement,
  isValidElement,
  createContext,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal, flushSync } from "react-dom";

import { isElement, isHTMLElement, isNode } from "~/lib/domRealm";
import { cn } from "~/lib/utils";

import {
  TOOLTIP_COLLISION_PADDING,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  useTooltipScrollTracker,
} from "./tooltip";

// Base UI's tooltip timing: open after a rest, reopen at once right after another closed.
const OPEN_DELAY_MS = 600;
const REOPEN_WINDOW_MS = 400;
// Time to travel from the trigger into a hoverable popup.
const CLOSE_GRACE_MS = 100;

interface SharedTooltipContent {
  readonly render: () => ReactNode;
  /** Comparable key that changes whenever `render()` output changes while open. */
  readonly contentKey?: unknown;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  readonly sideOffset?: number;
  readonly holdPositionOnExit?: boolean;
  /** A left or right popup with no room beside its trigger opens beside the pointer instead. */
  readonly besidePointer?: boolean;
  /** Chooses where the popup opens, read when it opens. */
  readonly place?: (trigger: HTMLElement) => SharedTooltipPlacement | null;
  readonly variant?: "default" | "glass" | "code";
  readonly className?: string;
}

export interface SharedTooltipPlacement {
  readonly rect: () => DOMRect;
  readonly side: NonNullable<SharedTooltipContent["side"]>;
  readonly align: NonNullable<SharedTooltipContent["align"]>;
  /** The pointer passes through to whatever is under the popup. */
  readonly passThrough?: boolean;
  /** Draws the popup in another window instead, which `show` sizes and places. */
  readonly outside?: SharedTooltipOutsideHost;
}

export interface SharedTooltipOutsideHost {
  readonly root: HTMLElement;
  readonly show: (size: { readonly width: number; readonly height: number }) => void;
  readonly hide: () => void;
}

function OutsidePopup({
  host,
  open,
  children,
}: {
  host: SharedTooltipOutsideHost;
  open: boolean;
  children: ReactNode;
}) {
  const card = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sizes and shows the card's desktop window, an external system
  useLayoutEffect(() => {
    const element = card.current;
    if (!open || !element) {
      host.hide();
      return;
    }
    const show = () => host.show({ width: element.offsetWidth, height: element.offsetHeight });
    show();
    const observer = new ResizeObserver(show);
    observer.observe(element);
    return () => observer.disconnect();
  }, [host, open]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hides the card's desktop window when the popup unmounts
  useEffect(() => () => host.hide(), [host]);
  return createPortal(
    <div
      ref={card}
      className="absolute top-0 left-0 w-max max-w-80 overflow-hidden rounded-md border bg-popover px-2 text-xs leading-snug text-popover-foreground"
    >
      {children}
    </div>,
    host.root,
  );
}

function placedAnchor(anchor: HTMLElement, placement: SharedTooltipPlacement) {
  let rect: DOMRect | undefined;
  let frozen = false;
  return {
    contextElement: anchor,
    getBoundingClientRect() {
      if (!frozen || !rect) rect = placement.rect();
      return rect;
    },
    freeze() {
      frozen = true;
    },
  };
}

interface SharedTooltipState extends SharedTooltipContent {
  readonly anchor: HTMLElement;
  /** Where `place` opened it, so a refresh keeps that side. */
  readonly placement: SharedTooltipPlacement | null;
  readonly positionAnchor:
    | ReturnType<typeof createPositionAnchor>
    | ReturnType<typeof placedAnchor>
    | undefined;
  readonly open: boolean;
}

interface HoveredTrigger {
  readonly content: SharedTooltipContent;
  readonly onHover: () => void;
}

interface SharedTooltipApi {
  /** Where the pointer last was over a `besidePointer` trigger. */
  point(anchor: HTMLElement, clientX: number): void;
  hover(anchor: HTMLElement, content: SharedTooltipContent, onHover: () => void): void;
  leave(anchor: HTMLElement, relatedTarget: EventTarget | null): void;
  show(anchor: HTMLElement, content: SharedTooltipContent, immediate: boolean): void;
  refresh(anchor: HTMLElement, content: SharedTooltipContent): void;
  hide(anchor: HTMLElement): void;
  /** A press closes it at once, as Base UI's closeOnClick does. */
  dismiss(anchor: HTMLElement): void;
  /** An unmounting trigger drops its own pending open and closes the popup only if it is its. */
  release(anchor: HTMLElement): void;
  holdOpen(): void;
}

function setAriaDescribedBy(element: HTMLElement, id: string, present: boolean) {
  const tokens = (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  const next = present
    ? tokens.includes(id)
      ? tokens
      : [...tokens, id]
    : tokens.filter((token) => token !== id);
  if (next.length > 0) element.setAttribute("aria-describedby", next.join(" "));
  else element.removeAttribute("aria-describedby");
}

interface BesidePointer {
  readonly side: SharedTooltipContent["side"];
  readonly sideOffset: number;
  readonly pointerX: () => number | null;
  readonly popup: () => HTMLElement | null;
}

function createPositionAnchor(anchor: HTMLElement, beside: BesidePointer | null) {
  let rect: DOMRect | undefined;
  let frozen = false;
  // Read once the popup opens, so it stays put while the pointer moves along the trigger.
  let pointerX: number | null | undefined;
  const measure = () => {
    const box = anchor.getBoundingClientRect();
    if (beside === null || (beside.side !== "left" && beside.side !== "right")) return box;
    const needed =
      (beside.popup()?.offsetWidth ?? 0) + beside.sideOffset + TOOLTIP_COLLISION_PADDING;
    const room =
      beside.side === "right"
        ? (anchor.ownerDocument.defaultView?.innerWidth ?? Infinity) - box.right
        : box.left;
    if (room >= needed) return box;
    pointerX ??= beside.pointerX();
    // A keyboard open has no pointer over this trigger.
    if (pointerX === null) return box;
    return DOMRect.fromRect({ x: pointerX, y: box.top, width: 0, height: box.height });
  };
  return {
    contextElement: anchor,
    getBoundingClientRect() {
      if (!frozen || !rect) rect = measure();
      return rect;
    },
    freeze() {
      frozen = true;
    },
  };
}

const SharedTooltipContext = createContext<SharedTooltipApi | null>(null);

/**
 * One tooltip for many triggers: a long message would otherwise mount a Base UI tooltip per
 * link and file chip, and almost none of them are ever hovered.
 */
export function SharedTooltipProvider({ children }: { children: ReactNode }) {
  const popupId = useId();
  const [state, setState] = useState<SharedTooltipState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<SharedTooltipState | null>(null);
  const lastClosedAt = useRef(0);
  const current = useRef<SharedTooltipState | null>(null);
  const hovered = useRef<WeakMap<HTMLElement, HoveredTrigger>>(new WeakMap());
  const pointer = useRef<{ readonly anchor: HTMLElement; readonly x: number } | null>(null);
  const popup = useRef<HTMLDivElement | null>(null);

  const commit = (next: SharedTooltipState | null) => {
    current.current = next;
    setState(next);
  };
  const clearTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  };
  const findHoveredAncestor = (
    relatedTarget: EventTarget | null,
  ): [HTMLElement, HoveredTrigger] | null => {
    let node: Node | null = isNode(relatedTarget) ? relatedTarget : null;
    while (node) {
      if (isHTMLElement(node)) {
        const entry = hovered.current.get(node);
        if (entry) return [node, entry];
      }
      node = node.parentNode;
    }
    return null;
  };
  const [api] = useState<SharedTooltipApi>(() => {
    const show: SharedTooltipApi["show"] = (anchor, content, immediate) => {
      clearTimer();
      const placement = content.place?.(anchor) ?? null;
      const next = {
        ...content,
        ...(placement ? { side: placement.side, align: placement.align } : {}),
        anchor,
        placement,
        positionAnchor: placement
          ? placedAnchor(anchor, placement)
          : content.holdPositionOnExit || content.besidePointer
            ? createPositionAnchor(
                anchor,
                content.besidePointer
                  ? {
                      side: content.side,
                      sideOffset: content.sideOffset ?? 4,
                      pointerX: () =>
                        pointer.current?.anchor === anchor ? pointer.current.x : null,
                      popup: () => popup.current,
                    }
                  : null,
              )
            : undefined,
        open: true,
      };
      // A Root that mounts open skips Base UI's mount transition, so the popup would slide in from (0,0).
      if (!current.current) flushSync(() => commit({ ...next, open: false }));
      const open = current.current?.open === true;
      const reopen = performance.now() - lastClosedAt.current < REOPEN_WINDOW_MS;
      if (immediate || open || reopen) {
        commit(next);
        return;
      }
      pending.current = next;
      timer.current = setTimeout(() => {
        const next = pending.current;
        pending.current = null;
        if (next) commit(next);
      }, OPEN_DELAY_MS);
    };
    const hover: SharedTooltipApi["hover"] = (anchor, content, onHover) => {
      hovered.current.set(anchor, { content, onHover });
      show(anchor, content, false);
      onHover();
    };
    const hide: SharedTooltipApi["hide"] = (anchor) => {
      if (pending.current?.anchor === anchor) {
        clearTimer();
        return;
      }
      if (current.current?.anchor !== anchor || !current.current.open) return;
      // Hover-only triggers can move as soon as the pointer leaves, during the close grace period.
      current.current.positionAnchor?.freeze();
      clearTimer();
      timer.current = setTimeout(() => {
        if (current.current?.open) lastClosedAt.current = performance.now();
        if (current.current) commit({ ...current.current, open: false });
      }, CLOSE_GRACE_MS);
    };
    return {
      point(anchor, clientX) {
        pointer.current = { anchor, x: clientX };
      },
      hover,
      leave(anchor, relatedTarget) {
        if (pointer.current?.anchor === anchor) pointer.current = null;
        hovered.current.delete(anchor);
        const isOwnActive = current.current?.anchor === anchor && current.current.open;
        const isOwnPending = pending.current?.anchor === anchor;
        if (isOwnActive || isOwnPending) {
          // Moving back onto an enclosing trigger fires no pointerenter there, so restore it here.
          const ancestor = findHoveredAncestor(relatedTarget);
          if (ancestor) {
            const [parentAnchor, parentEntry] = ancestor;
            hover(parentAnchor, parentEntry.content, parentEntry.onHover);
            return;
          }
        }
        hide(anchor);
      },
      show,
      refresh(anchor, content) {
        const existingHover = hovered.current.get(anchor);
        if (existingHover) hovered.current.set(anchor, { ...existingHover, content });
        if (pending.current?.anchor === anchor) {
          pending.current = { ...pending.current, ...content };
        }
        const active = current.current;
        if (!active || active.anchor !== anchor) return;
        // A placed popup keeps the side it opened on.
        const { side, align } = active.placement ? active : content;
        if (
          active.contentKey === content.contentKey &&
          active.side === side &&
          active.align === align &&
          active.sideOffset === content.sideOffset &&
          active.variant === content.variant &&
          active.className === content.className
        ) {
          return;
        }
        commit({
          ...active,
          ...content,
          ...(active.placement ? { side: active.side, align: active.align } : {}),
        });
      },
      hide,
      dismiss(anchor) {
        clearTimer();
        if (current.current?.anchor !== anchor) return;
        if (current.current.open) lastClosedAt.current = 0;
        current.current.positionAnchor?.freeze();
        commit({ ...current.current, open: false });
      },
      release(anchor) {
        hovered.current.delete(anchor);
        if (pending.current?.anchor === anchor) clearTimer();
        if (current.current?.anchor === anchor && current.current.open) {
          current.current.positionAnchor?.freeze();
          commit({ ...current.current, open: false });
        }
      },
      holdOpen() {
        clearTimer();
      },
    };
  });

  const activeAnchor = state?.open ? state.anchor : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links the active trigger DOM element to the shared tooltip popup via aria-describedby
  useEffect(() => {
    if (!activeAnchor) return;
    setAriaDescribedBy(activeAnchor, popupId, true);
    return () => setAriaDescribedBy(activeAnchor, popupId, false);
  }, [activeAnchor, popupId]);

  return (
    <SharedTooltipContext value={api}>
      {children}
      {state?.placement?.outside ? (
        <OutsidePopup host={state.placement.outside} open={state.open}>
          {state.render()}
        </OutsidePopup>
      ) : state ? (
        <Tooltip
          open={state.open}
          onOpenChange={(open) => {
            if (!open) api.hide(state.anchor);
          }}
        >
          <TooltipPopup
            ref={popup}
            id={popupId}
            anchor={state.positionAnchor ?? state.anchor}
            side={state.side ?? "top"}
            align={state.align ?? "center"}
            sideOffset={state.sideOffset ?? 4}
            variant={state.variant ?? "default"}
            className={cn(
              state.placement?.passThrough ? "pointer-events-none" : "pointer-events-auto",
              state.className,
            )}
            onMouseEnter={() => api.holdOpen()}
            onMouseLeave={(event) => {
              const next = event.relatedTarget;
              if (isNode(next) && state.anchor.contains(next)) return;
              api.hide(state.anchor);
            }}
          >
            {state.render()}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </SharedTooltipContext>
  );
}

export interface SharedTooltipTriggerProps {
  onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: (event: PointerEvent<HTMLElement>) => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: (event: FocusEvent<HTMLElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLElement>) => void;
}

/**
 * Props that show `content` on the shared tooltip, or null outside a SharedTooltipProvider.
 * A disabled trigger opens nothing, and closes the tooltip if it was showing.
 */
export function useSharedTooltip(
  content: SharedTooltipContent,
  enabled = true,
): SharedTooltipTriggerProps | null {
  const api = use(SharedTooltipContext);
  const scrollTracker = useTooltipScrollTracker();
  const anchorRef = useRef<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes an open shared tooltip when its trigger's label changes, and closes it when the trigger is disabled
  useEffect(() => {
    if (!api || !anchorRef.current) return;
    if (enabled) api.refresh(anchorRef.current, content);
    // Only this trigger's own pending open or popup; another trigger's must survive.
    else api.release(anchorRef.current);
  }, [api, content, enabled]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a removed trigger fires no pointerleave, so it must close the popup anchored to it
  useEffect(
    () => () => {
      if (api && anchorRef.current) api.release(anchorRef.current);
    },
    [api],
  );
  if (!api) return null;
  return {
    // Touch never opens it, as Base UI's mouseOnly trigger; taps also send compatibility mouse events.
    onPointerEnter: (event) => {
      if (event.pointerType === "touch" || !enabled) return;
      const trigger = event.currentTarget;
      anchorRef.current = trigger;
      if (content.besidePointer) api.point(trigger, event.clientX);
      // Scrolling the timeline closes it, as it does a TooltipTrigger's.
      api.hover(trigger, content, () =>
        scrollTracker?.hover(trigger, api, () => api.dismiss(trigger)),
      );
    },
    onPointerLeave: (event) => api.leave(event.currentTarget, event.relatedTarget),
    // Keyboard focus shows it at once, as Base UI does.
    onFocus: (event) => {
      // A wrapper's handler sees focus bubble from the control inside it, so check the focused element.
      const focused = isElement(event.target) ? event.target : event.currentTarget;
      if (enabled && focused.matches(":focus-visible")) {
        anchorRef.current = event.currentTarget;
        api.show(event.currentTarget, content, true);
      }
    },
    onBlur: (event) => api.hide(event.currentTarget),
    onPointerDown: (event) => api.dismiss(event.currentTarget),
    ...(content.besidePointer
      ? {
          onPointerMove: (event: PointerEvent<HTMLElement>) =>
            api.point(event.currentTarget, event.clientX),
        }
      : {}),
  };
}

type Handlers = Partial<Record<keyof SharedTooltipTriggerProps, (event: never) => void>>;

/** The trigger's own handlers run first, then the shared tooltip's. */
export function withSharedTooltip<Props>(
  element: ReactElement<Props>,
  tooltip: SharedTooltipTriggerProps,
  children?: ReactNode,
): ReactElement {
  const own = element.props as Handlers;
  const merged: Record<string, (event: never) => void> = {};
  for (const key of Object.keys(tooltip) as Array<keyof SharedTooltipTriggerProps>) {
    const shared = tooltip[key] as (event: never) => void;
    const mine = own[key];
    merged[key] = mine
      ? (event) => {
          mine(event);
          shared(event);
        }
      : shared;
  }
  return children === undefined
    ? cloneElement(element, merged as Partial<Props>)
    : cloneElement(element, merged as Partial<Props>, children);
}

// A disabled control gets no pointer events, so its tooltip is unreachable anyway; treating it as a
// disabled trigger also closes a tooltip that was open when the control became disabled.
function renderedDisabled(element: ReactElement): boolean {
  const props = element.props as { disabled?: unknown; render?: unknown };
  if (props.disabled === true) return true;
  return isValidElement(props.render) && renderedDisabled(props.render);
}

/** A tooltip on `render`: the shared one inside a SharedTooltipProvider, Base UI's otherwise. */
export function SharedTooltipTrigger({
  render,
  children,
  label,
  side = "top",
  align,
  sideOffset,
  holdPositionOnExit = false,
  besidePointer = false,
  place,
  variant,
  className,
  disabled = false,
}: {
  render: ReactElement;
  children?: ReactNode;
  label: ReactNode;
  side?: SharedTooltipContent["side"];
  align?: SharedTooltipContent["align"];
  sideOffset?: SharedTooltipContent["sideOffset"];
  holdPositionOnExit?: boolean;
  besidePointer?: boolean;
  place?: SharedTooltipContent["place"];
  variant?: SharedTooltipContent["variant"];
  className?: SharedTooltipContent["className"];
  disabled?: boolean | undefined;
}) {
  const inactive = disabled === true || renderedDisabled(render);
  const tooltip = useSharedTooltip(
    {
      render: () => label,
      contentKey: label,
      side,
      holdPositionOnExit,
      besidePointer,
      ...(place ? { place } : {}),
      ...(align ? { align } : {}),
      ...(sideOffset === undefined ? {} : { sideOffset }),
      ...(variant ? { variant } : {}),
      ...(className ? { className } : {}),
    },
    !inactive,
  );
  if (tooltip) return withSharedTooltip(render, tooltip, children);
  return (
    <Tooltip disabled={inactive}>
      <TooltipTrigger render={render}>{children}</TooltipTrigger>
      <TooltipPopup
        side={side}
        {...(align ? { align } : {})}
        {...(sideOffset === undefined ? {} : { sideOffset })}
        {...(variant ? { variant } : {})}
        {...(className ? { className } : {})}
      >
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}
