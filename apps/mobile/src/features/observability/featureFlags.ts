import type { PostHog, PostHogFeatureFlagsLoaded } from "posthog-react-native";
import { useSyncExternalStore } from "react";

import { posthogClient } from "./posthog";

/** Flags the app reads, with the value used before flags load and in builds without PostHog. */
export const MOBILE_FEATURE_FLAGS = {
  mobile_session_replay: true,
} as const satisfies Record<string, boolean | string>;

export type MobileFeatureFlagKey = keyof typeof MOBILE_FEATURE_FLAGS;
export type MobileFeatureFlagValue<K extends MobileFeatureFlagKey> =
  (typeof MOBILE_FEATURE_FLAGS)[K] extends boolean ? boolean : string;

type FeatureFlagPayload = NonNullable<ReturnType<PostHog["getFeatureFlagResult"]>>["payload"];

const EMPTY_FLAGS: ReadonlyArray<string> = [];

// Payloads and the active list are objects, so each load caches them once to keep snapshots stable.
let payloads = new Map<string, FeatureFlagPayload>();
let activeFlags: ReadonlyArray<string> | null = null;
const listeners = new Set<() => void>();

posthogClient?.onFeatureFlags(() => {
  payloads = new Map();
  activeFlags = null;
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A variant turns a boolean flag on; a boolean never replaces a string flag's default. */
export function getMobileFeatureFlag<K extends MobileFeatureFlagKey>(
  key: K,
): MobileFeatureFlagValue<K> {
  const fallback: boolean | string = MOBILE_FEATURE_FLAGS[key];
  const value = posthogClient?.getFeatureFlag(key);
  const resolved =
    typeof fallback === "boolean"
      ? value === undefined
        ? fallback
        : value !== false
      : typeof value === "string"
        ? value
        : fallback;
  return resolved as MobileFeatureFlagValue<K>;
}

export function isMobileFeatureFlagEnabled(key: string, defaultValue = false): boolean {
  return posthogClient?.isFeatureEnabled(key, { defaultValue }) ?? defaultValue;
}

export function getMobileFeatureFlagVariant(key: string): string | boolean | undefined {
  return posthogClient?.getFeatureFlag(key);
}

export function getMobileFeatureFlagPayload(key: string): FeatureFlagPayload {
  if (!posthogClient) return undefined;
  if (!payloads.has(key)) {
    payloads.set(
      key,
      posthogClient.getFeatureFlagResult(key, { sendFeatureFlagEvent: false })?.payload,
    );
  }
  return payloads.get(key);
}

export function getActiveMobileFeatureFlags(): ReadonlyArray<string> {
  if (!posthogClient) return EMPTY_FLAGS;
  activeFlags ??=
    posthogClient
      .getAllFeatureFlags()
      ?.filter((flag) => flag.enabled)
      .map((flag) => flag.key) ?? EMPTY_FLAGS;
  return activeFlags;
}

/** Null in builds without PostHog. Rejects only on errors the SDK throws, not failed loads. */
export async function reloadMobileFeatureFlags(): Promise<PostHogFeatureFlagsLoaded | null> {
  return posthogClient ? await posthogClient.reloadFeatureFlagsAsync() : null;
}

export function useMobileFeatureFlag<K extends MobileFeatureFlagKey>(
  key: K,
): MobileFeatureFlagValue<K> {
  return useSyncExternalStore(subscribe, () => getMobileFeatureFlag(key));
}

export function useBooleanFeatureFlag(key: string, defaultValue = false): boolean {
  return useSyncExternalStore(subscribe, () => isMobileFeatureFlagEnabled(key, defaultValue));
}

export function useFeatureFlagVariant(key: string): string | boolean | undefined {
  return useSyncExternalStore(subscribe, () => getMobileFeatureFlagVariant(key));
}

export function useFeatureFlagPayloadValue(key: string): FeatureFlagPayload {
  return useSyncExternalStore(subscribe, () => getMobileFeatureFlagPayload(key));
}

export function useActiveMobileFeatureFlags(): ReadonlyArray<string> {
  return useSyncExternalStore(subscribe, getActiveMobileFeatureFlags);
}
