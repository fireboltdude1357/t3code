import Constants from "expo-constants";

import { setAccountIdentityObserver } from "../../lib/accountIdentityObserver";
import { setErrorReporter } from "../../lib/errorReporter";
import { crashReportsUserEnabled } from "./diagnosticsSetting";
import {
  buildPostHogSessionReplayUrl,
  extractNavigationScreenName,
  resolvePostHogConfig,
} from "./posthogConfig";

const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;

export const posthogConfig = resolvePostHogConfig();

// Loaded only when configured, so builds without a key never evaluate the SDK.
const posthogModule =
  posthogConfig === null
    ? null
    : (require("posthog-react-native") as typeof import("posthog-react-native"));

export const PostHogProvider = posthogModule?.PostHogProvider ?? null;

export const posthogClient =
  posthogConfig === null || posthogModule === null
    ? null
    : new posthogModule.PostHog(posthogConfig.apiKey, {
        host: posthogConfig.host,
        enableSessionReplay: true,
        sessionReplayConfig: {
          maskAllTextInputs: false,
          maskAllImages: false,
          captureLog: true,
          captureNetworkTelemetry: false,
          throttleDelayMs: 500,
        },
        captureAppLifecycleEvents: true,
        preloadFeatureFlags: true,
        capturePushNotificationSubscriptions: false,
        capturePushNotificationOpened: false,
        // Its rejection tracker would replace Observe's and LogBox's; observe.ts forwards instead.
        errorTracking: { autocapture: { uncaughtExceptions: true, unhandledRejections: false } },
        before_send: (event) => {
          if (event.event === "$exception" && !crashReportsUserEnabled()) return null;
          // Opened links carry pairing and sign-in tokens.
          const { url: _url, ...properties } = event.properties ?? {};
          return {
            ...event,
            properties: {
              ...properties,
              client: "mobile",
              ...(typeof appVariant === "string" ? { app_variant: appVariant } : {}),
            },
          };
        },
      });

export const posthogAvailable = posthogClient !== null;

let lastScreenName: string | null = null;
let identifiedAccountId: string | null = null;
const resetListeners = new Set<() => void>();

export function onPostHogReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => resetListeners.delete(listener);
}

export function getPostHogSessionId(): string | null {
  return posthogClient?.getSessionId() || null;
}

export function getPostHogSessionReplayUrl(): string | null {
  const sessionId = getPostHogSessionId();
  return posthogConfig && sessionId ? buildPostHogSessionReplayUrl(posthogConfig, sessionId) : null;
}

export async function isPostHogSessionReplayActive(): Promise<boolean> {
  return (await posthogClient?.isSessionReplayActive()) ?? false;
}

export function trackPostHogScreen(state: Parameters<typeof extractNavigationScreenName>[0]): void {
  if (!posthogClient) return;
  const screenName = extractNavigationScreenName(state);
  if (screenName === null || screenName === lastScreenName) return;
  lastScreenName = screenName;
  void posthogClient.screen(screenName);
}

export function capturePostHogException(
  error: unknown,
  additionalProperties?: Readonly<Record<string, string>>,
): void {
  if (!crashReportsUserEnabled()) return;
  posthogClient?.captureException(error, additionalProperties);
}

export function identifyPostHogAccount(accountId: string): void {
  if (!posthogClient || identifiedAccountId === accountId) return;
  identifiedAccountId = accountId;
  posthogClient.identify(accountId);
}

export function resetPostHogAccount(): void {
  if (!posthogClient) return;
  const hasPersistedIdentity = posthogClient.getDistinctId() !== posthogClient.getAnonymousId();
  if (identifiedAccountId === null && !hasPersistedIdentity) return;
  identifiedAccountId = null;
  posthogClient.reset();
  for (const listener of resetListeners) listener();
}

export async function flushPostHog(): Promise<void> {
  await posthogClient?.flush();
}

if (posthogClient) {
  setErrorReporter(capturePostHogException);
  setAccountIdentityObserver({
    onActivate: identifyPostHogAccount,
    onDeactivate: resetPostHogAccount,
  });
}
