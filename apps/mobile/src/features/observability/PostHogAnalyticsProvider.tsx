import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { useEffect, type ReactNode } from "react";

import {
  identifyPostHogAccount,
  PostHogProvider,
  posthogClient,
  resetPostHogAccount,
} from "./posthog";

const AUTOCAPTURE = { captureScreens: false, captureTouches: true } as const;
const FILL = { flex: 1 } as const;

export function PostHogAnalyticsProvider(props: { readonly children: ReactNode }) {
  if (!posthogClient || !PostHogProvider) return props.children;
  return (
    <PostHogProvider client={posthogClient} autocapture={AUTOCAPTURE} style={FILL}>
      <PostHogIdentitySync />
      {props.children}
    </PostHogProvider>
  );
}

function PostHogIdentitySync() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ties PostHog's person to the signed-in T3 account, and forgets it on sign-out
  useEffect(() => {
    if (accountId) identifyPostHogAccount(accountId);
    else resetPostHogAccount();
  }, [accountId]);
  return null;
}
