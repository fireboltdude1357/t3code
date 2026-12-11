import Constants from "expo-constants";

export interface PostHogPublicConfig {
  readonly apiKey: string;
  readonly host: string;
  readonly projectId: string | null;
}

type ExpoExtra =
  | {
      readonly posthog?: { readonly [Key in keyof PostHogPublicConfig]?: unknown } | null;
    }
  | undefined;

/** The route tree React Navigation reports; nested states may be partial and omit `index`. */
interface NavigationRouteTree {
  readonly index?: number;
  readonly routes: ReadonlyArray<{ readonly name: string; readonly state?: NavigationRouteTree }>;
}

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

const POSTHOG_APP_HOST_BY_INGEST_HOST: Readonly<Record<string, string>> = {
  "https://us.i.posthog.com": "https://us.posthog.com",
  "https://eu.i.posthog.com": "https://eu.posthog.com",
};

function trimNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Null in builds without `EXPO_PUBLIC_POSTHOG_KEY`, which then load no PostHog client. */
export function resolvePostHogConfig(
  extra: ExpoExtra = Constants.expoConfig?.extra,
): PostHogPublicConfig | null {
  const section = extra?.posthog;
  const apiKey = trimNonEmpty(section?.apiKey);
  const host = trimNonEmpty(section?.host) ?? DEFAULT_POSTHOG_HOST;
  if (apiKey === null || !isHttpsUrl(host)) return null;
  const projectId = trimNonEmpty(section?.projectId);
  return { apiKey, host, projectId: projectId && /^\d+$/.test(projectId) ? projectId : null };
}

export function posthogAppHostFromIngestHost(ingestHost: string): string {
  const host = ingestHost.replace(/\/+$/, "");
  return POSTHOG_APP_HOST_BY_INGEST_HOST[host] ?? host;
}

export function buildPostHogSessionReplayUrl(
  config: PostHogPublicConfig,
  sessionId: string,
): string | null {
  if (config.projectId === null || !sessionId) return null;
  return `${posthogAppHostFromIngestHost(config.host)}/project/${config.projectId}/replay/${encodeURIComponent(sessionId)}`;
}

/** Route names only: params carry thread IDs and file paths. */
export function extractNavigationScreenName(state: NavigationRouteTree | undefined): string | null {
  const names: string[] = [];
  let current = state;
  while (current && current.routes.length > 0) {
    const route = current.routes[current.index ?? current.routes.length - 1];
    if (!route) break;
    names.push(route.name);
    current = route.state;
  }
  return names.length > 0 ? names.join("/") : null;
}
