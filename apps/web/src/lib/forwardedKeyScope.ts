let forwarding = false;

/**
 * Dispatches a key the popped-out sidebar handed to the main window. Focus lives in the popout,
 * so the main document's activeElement is stale for the duration.
 */
export function dispatchForwardedKey(dispatch: () => void): void {
  forwarding = true;
  try {
    dispatch();
  } finally {
    forwarding = false;
  }
}

export function isForwardingKey(): boolean {
  return forwarding;
}
