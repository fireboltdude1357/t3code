import { createContext, use } from "react";

const PortalContainerContext = createContext<HTMLElement | null>(null);

/** Where popups portal instead of the main document's body, such as the popped-out sidebar's window. */
export const PortalContainerProvider = PortalContainerContext.Provider;

export function usePortalContainer(): HTMLElement | undefined {
  return use(PortalContainerContext) ?? undefined;
}
