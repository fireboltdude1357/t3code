import type { ComponentProps, ReactNode } from "react";
import { SharedTooltipTrigger, type SharedTooltipPlacement } from "./ui/shared-tooltip";
import { TooltipPopup } from "./ui/tooltip";
import { cn } from "~/lib/utils";
import { sidebarHoverCardHost } from "./sidebar/sidebarHoverCardWindow";

const HOVER_CARD_CLASS_NAME = "max-w-80 text-left whitespace-normal";

// PROTOTYPE: variant switcher for the popped-out sidebar's hover card.
export const HOVER_CARD_VARIANTS = ["pointer", "attached", "dock", "outside"] as const;
export type HoverCardVariant = (typeof HOVER_CARD_VARIANTS)[number];
export const HOVER_CARD_VARIANT_KEY = "t3code:prototype:popout-hover-card";
export function readHoverCardVariant(): HoverCardVariant {
  try {
    const value = window.localStorage.getItem(HOVER_CARD_VARIANT_KEY);
    return (HOVER_CARD_VARIANTS as readonly string[]).includes(value ?? "")
      ? (value as HoverCardVariant)
      : "pointer";
  } catch {
    return "pointer";
  }
}
const CARD_WIDTH = 320;
const INSET = 8;

function placeInNarrowWindow(trigger: HTMLElement): SharedTooltipPlacement | null {
  const view = trigger.ownerDocument.defaultView;
  if (!view) return null;
  const box = trigger.getBoundingClientRect();
  if (view.innerWidth - box.right >= CARD_WIDTH + 12) return null;
  const variant = readHoverCardVariant();
  if (variant === "attached") {
    return {
      side: "bottom",
      align: "start",
      passThrough: true,
      rect: () => {
        const now = trigger.getBoundingClientRect();
        return DOMRect.fromRect({ x: INSET, y: now.top, width: 0, height: now.height });
      },
    };
  }
  if (variant === "outside") {
    const host = sidebarHoverCardHost(trigger);
    if (host) {
      return {
        side: "right",
        align: "start",
        outside: host,
        rect: () => trigger.getBoundingClientRect(),
      };
    }
  }
  if (variant === "dock") {
    const top = box.top + box.height / 2 > view.innerHeight / 2;
    return {
      side: top ? "bottom" : "top",
      align: "start",
      passThrough: true,
      rect: () =>
        DOMRect.fromRect({ x: INSET, y: top ? 0 : view.innerHeight, width: 0, height: 0 }),
    };
  }
  return null;
}

export function ThreadHoverCardPopup({ className, ...props }: ComponentProps<typeof TooltipPopup>) {
  return (
    <TooltipPopup {...props} variant="glass" className={cn(HOVER_CARD_CLASS_NAME, className)} />
  );
}

/** A thread hover card on `render`, drawn by the shared tooltip so a list of rows mounts none. */
export function ThreadHoverCardTrigger({
  card,
  side = "right",
  align = "start",
  sideOffset = 4,
  ...props
}: Omit<ComponentProps<typeof SharedTooltipTrigger>, "label" | "variant" | "className"> & {
  card: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      {...props}
      label={card}
      side={side}
      align={align}
      sideOffset={sideOffset}
      // A sidebar as wide as its window, as when popped out, leaves no room beside the row.
      besidePointer
      place={placeInNarrowWindow}
      variant="glass"
      className={HOVER_CARD_CLASS_NAME}
    />
  );
}

export function ThreadHoverCard({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 max-w-80 flex-col gap-2 px-1 py-2">
      <div className="min-w-0 truncate text-xs leading-tight font-medium text-foreground">
        {title}
      </div>
      <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">{children}</div>
      {footer}
    </div>
  );
}
