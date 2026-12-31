import type { ReactNode } from "react";

import { PostHogProvider, posthogClient } from "./posthog";

const AUTOCAPTURE = { captureScreens: false, captureTouches: true } as const;
const FILL = { flex: 1 } as const;

export function PostHogAnalyticsProvider(props: { readonly children: ReactNode }) {
  if (!posthogClient || !PostHogProvider) return props.children;
  return (
    <PostHogProvider client={posthogClient} autocapture={AUTOCAPTURE} style={FILL}>
      {props.children}
    </PostHogProvider>
  );
}
