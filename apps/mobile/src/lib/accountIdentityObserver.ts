interface AccountIdentityObserver {
  readonly onActivate: (accountId: string) => void;
  readonly onDeactivate: () => void;
}

let observer: AccountIdentityObserver | null = null;
let lastState:
  | { readonly kind: "active"; readonly accountId: string }
  | { readonly kind: "inactive" }
  | null = null;

/** Lets observability follow relay account sign-in/out without pulling native SDKs into cloud tests. */
export function setAccountIdentityObserver(next: AccountIdentityObserver | null): void {
  observer = next;
  if (!observer || !lastState) return;
  if (lastState.kind === "active") observer.onActivate(lastState.accountId);
  else observer.onDeactivate();
}

export function notifyAccountActivated(accountId: string): void {
  lastState = { kind: "active", accountId };
  observer?.onActivate(accountId);
}

export function notifyAccountDeactivated(): void {
  lastState = { kind: "inactive" };
  observer?.onDeactivate();
}
