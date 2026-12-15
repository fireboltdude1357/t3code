import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    EXPO_PUBLIC_POSTHOG_KEY: process.env.EXPO_PUBLIC_POSTHOG_KEY,
    EXPO_PUBLIC_POSTHOG_PROJECT_ID: process.env.EXPO_PUBLIC_POSTHOG_PROJECT_ID,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("passes PostHog settings to the app and keeps its push tap hook off", async () => {
  vi.stubEnv("EXPO_PUBLIC_POSTHOG_KEY", undefined);
  vi.stubEnv("EXPO_PUBLIC_POSTHOG_PROJECT_ID", undefined);
  const unconfigured = await loadConfig("production");
  expect(
    unconfigured.ios?.infoPlist?.["com.posthog.posthog.CAPTURE_PUSH_NOTIFICATION_OPENED"],
  ).toBe(false);
  expect(unconfigured.extra?.posthog).toEqual({
    apiKey: null,
    host: "https://us.i.posthog.com",
    projectId: null,
  });

  vi.stubEnv("EXPO_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.stubEnv("EXPO_PUBLIC_POSTHOG_PROJECT_ID", "12345");
  const configured = await loadConfig("production");
  expect(configured.extra?.posthog).toEqual({
    apiKey: "phc_test",
    host: "https://us.i.posthog.com",
    projectId: "12345",
  });
});
