import type { ComponentProps, ReactNode } from "react";
import { SharedTooltipTrigger, type SharedTooltipPlacement } from "./ui/shared-tooltip";
import { TooltipPopup } from "./ui/tooltip";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

const HOVER_CARD_CLASS_NAME = "max-w-80 text-left whitespace-normal";
// `max-w-80`, in rem so it follows the interface text size.
const CARD_MAX_WIDTH_REM = 20;
// The tooltip's collision padding.
const EDGE_PADDING_PX = 5;

/**
 * A row with no room beside it for the card, as in the popped-out sidebar, gets it across its
 * width directly below, or above for a row in the window's bottom third.
 */
function placeBelowWithoutRoom(
  trigger: HTMLElement,
  sideOffset: number,
): SharedTooltipPlacement | null {
  const view = trigger.ownerDocument.defaultView;
  if (!view) return null;
  const rem = Number.parseFloat(
    view.getComputedStyle(trigger.ownerDocument.documentElement).fontSize,
  );
  const needed = CARD_MAX_WIDTH_REM * rem + sideOffset + EDGE_PADDING_PX;
  const row = trigger.getBoundingClientRect();
  if (view.innerWidth - row.right >= needed) return null;
  return {
    side: row.bottom > (view.innerHeight * 2) / 3 ? "top" : "bottom",
    align: "start",
    overTriggers: true,
    // Opaque, inset from the row's edges and with a bright rim, so it reads as a card over the
    // list rather than a row in it, and the rows under it don't show through.
    variant: "default",
    className:
      "ms-1 w-[calc(var(--anchor-width)-0.5rem)] max-w-none border-foreground/20 data-ending-style:transition-none",
  };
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
      place={(trigger) => placeBelowWithoutRoom(trigger, sideOffset)}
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
    <div className="flex min-w-0 flex-col gap-2 px-1 py-2">
      <div
        className="min-w-0 text-xs leading-tight font-medium wrap-break-word text-foreground"
        dir={textDirection(title)}
      >
        {title}
      </div>
      <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">{children}</div>
      {footer}
    </div>
  );
}
