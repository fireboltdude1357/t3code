import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Flags = Record<string, { readonly value: boolean | string; readonly payload?: unknown }>;

const fake = vi.hoisted(() => {
  const state: { flags: Flags; onLoad: (() => void) | null; onReset: (() => void) | null } = {
    flags: {},
    onLoad: null,
    onReset: null,
  };
  const client = {
    getFeatureFlag: (key: string) => state.flags[key]?.value,
    isFeatureEnabled: (key: string, options: { defaultValue: boolean }) =>
      key in state.flags ? state.flags[key]!.value !== false : options.defaultValue,
    getFeatureFlagResult: (key: string) =>
      key in state.flags ? { key, payload: structuredClone(state.flags[key]!.payload) } : undefined,
    getAllFeatureFlags: () =>
      Object.entries(state.flags).map(([key, flag]) => ({ key, enabled: flag.value !== false })),
    onFeatureFlags: (callback: () => void) => {
      state.onLoad = callback;
      return () => {};
    },
    reloadFeatureFlagsAsync: async () => ({ flags: [], variants: {}, errorsLoading: false }),
  };
  const load = (flags: Flags) => {
    state.flags = flags;
    state.onLoad?.();
  };
  const reset = () => {
    state.flags = {};
    state.onReset?.();
  };
  const onPostHogReset = (callback: () => void) => {
    state.onReset = callback;
    return () => {};
  };
  return { client, load, reset, onPostHogReset };
});

vi.mock("./posthog", () => ({ posthogClient: fake.client, onPostHogReset: fake.onPostHogReset }));

const FeatureFlags = await import("./featureFlags");

beforeEach(() => fake.load({}));

describe("with PostHog configured", () => {
  it("falls back to the registry default until the flag loads", () => {
    expect(FeatureFlags.getMobileFeatureFlag("mobile_session_replay")).toBe(true);
    fake.load({ mobile_session_replay: { value: false } });
    expect(FeatureFlags.getMobileFeatureFlag("mobile_session_replay")).toBe(false);
    fake.load({ mobile_session_replay: { value: "test" } });
    expect(FeatureFlags.getMobileFeatureFlag("mobile_session_replay")).toBe(true);
  });

  it("keeps payload and active flag snapshots stable until the next load", () => {
    fake.load({ on: { value: true, payload: { limit: 3 } }, off: { value: false } });
    const payload = FeatureFlags.getMobileFeatureFlagPayload("on");
    const active = FeatureFlags.getActiveMobileFeatureFlags();
    expect(payload).toEqual({ limit: 3 });
    expect(active).toEqual(["on"]);
    expect(FeatureFlags.getMobileFeatureFlagPayload("on")).toBe(payload);
    expect(FeatureFlags.getActiveMobileFeatureFlags()).toBe(active);

    fake.load({ on: { value: true, payload: { limit: 4 } } });
    expect(FeatureFlags.getMobileFeatureFlagPayload("on")).toEqual({ limit: 4 });

    fake.reset();
    expect(FeatureFlags.getMobileFeatureFlagPayload("on")).toBeUndefined();
    expect(FeatureFlags.getActiveMobileFeatureFlags()).toEqual([]);
  });
});

describe("without PostHog", () => {
  it("returns defaults and skips reloads", async () => {
    vi.resetModules();
    vi.doMock("./posthog", () => ({ posthogClient: null, onPostHogReset: () => () => {} }));
    const Unconfigured = await import("./featureFlags");
    expect(Unconfigured.getMobileFeatureFlag("mobile_session_replay")).toBe(true);
    expect(Unconfigured.isMobileFeatureFlagEnabled("anything", true)).toBe(true);
    expect(Unconfigured.getMobileFeatureFlagPayload("anything")).toBeUndefined();
    expect(Unconfigured.getActiveMobileFeatureFlags()).toEqual([]);
    await expect(Unconfigured.reloadMobileFeatureFlags()).resolves.toBeNull();
  });
});
