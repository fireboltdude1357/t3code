export type ResponsiveSidebarState = "expanded" | "collapsed";

// The `max-md` breakpoint, also read when a shortcut fires.
export const SIDEBAR_MOBILE_QUERY = "(max-width: 767px)";

export function resolveSidebarState(input: {
  isMobile: boolean;
  open: boolean;
  openMobile: boolean;
}): ResponsiveSidebarState {
  return (input.isMobile ? input.openMobile : input.open) ? "expanded" : "collapsed";
}
