import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildPostHogSessionReplayUrl,
  extractNavigationScreenName,
  resolvePostHogConfig,
} from "./posthogConfig";

vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));

describe("resolvePostHogConfig", () => {
  it("stays off without a key or with an insecure host", () => {
    expect(resolvePostHogConfig(undefined)).toBeNull();
    expect(resolvePostHogConfig({ posthog: { apiKey: "  ", host: null } })).toBeNull();
    expect(
      resolvePostHogConfig({ posthog: { apiKey: "phc_key", host: "http://us.i.posthog.com" } }),
    ).toBeNull();
    expect(resolvePostHogConfig({ posthog: { apiKey: "phc_key", host: "not a url" } })).toBeNull();
  });

  it("defaults the host and keeps only numeric project IDs", () => {
    expect(resolvePostHogConfig({ posthog: { apiKey: " phc_key ", projectId: "123" } })).toEqual({
      apiKey: "phc_key",
      host: "https://us.i.posthog.com",
      projectId: "123",
    });
    expect(
      resolvePostHogConfig({
        posthog: { apiKey: "phc_key", host: "https://eu.i.posthog.com", projectId: "12a" },
      }),
    ).toEqual({ apiKey: "phc_key", host: "https://eu.i.posthog.com", projectId: null });
  });
});

describe("buildPostHogSessionReplayUrl", () => {
  it.each([
    ["https://us.i.posthog.com", "https://us.posthog.com/project/42/replay/abc%2F1"],
    ["https://eu.i.posthog.com/", "https://eu.posthog.com/project/42/replay/abc%2F1"],
    ["https://posthog.example.com/", "https://posthog.example.com/project/42/replay/abc%2F1"],
  ])("links %s sessions to the app host", (host, url) => {
    expect(buildPostHogSessionReplayUrl({ apiKey: "k", host, projectId: "42" }, "abc/1")).toBe(url);
  });

  it("needs a project ID and a session", () => {
    const host = "https://us.i.posthog.com";
    expect(buildPostHogSessionReplayUrl({ apiKey: "k", host, projectId: null }, "abc")).toBeNull();
    expect(buildPostHogSessionReplayUrl({ apiKey: "k", host, projectId: "42" }, "")).toBeNull();
  });
});

describe("extractNavigationScreenName", () => {
  it("joins the focused route names without params", () => {
    expect(extractNavigationScreenName(undefined)).toBeNull();
    expect(
      extractNavigationScreenName({
        index: 1,
        routes: [
          { name: "Home" },
          {
            name: "Settings",
            state: { routes: [{ name: "SettingsIndex" }, { name: "SettingsDiagnostics" }] },
          },
        ],
      }),
    ).toBe("Settings/SettingsDiagnostics");
  });
});
