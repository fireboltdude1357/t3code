import { create } from "zustand";

import { focusedSidebarPopoutRoot } from "./sidebar/sidebarPopoutState";

export type SnoozeChoice = { readonly snoozedUntil: string };
/** `container` is the popped-out sidebar's root when the request came from there. */
type Request = {
  readonly resolve: (choice: SnoozeChoice | null) => void;
  readonly container: HTMLElement | null;
};

export const useCustomSnoozeRequest = create<{ request: Request | null }>(() => ({
  request: null,
}));

export function requestCustomSnooze(): Promise<SnoozeChoice | null> {
  useCustomSnoozeRequest.getState().request?.resolve(null);
  const container = focusedSidebarPopoutRoot();
  return new Promise((resolve) =>
    useCustomSnoozeRequest.setState({ request: { resolve, container } }),
  );
}

export function finishCustomSnooze(choice: SnoozeChoice | null) {
  const request = useCustomSnoozeRequest.getState().request;
  useCustomSnoozeRequest.setState({ request: null });
  request?.resolve(choice);
}
