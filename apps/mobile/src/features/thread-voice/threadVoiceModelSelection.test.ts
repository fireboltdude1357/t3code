import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveVoiceCompanionModelSelection } from "./threadVoiceModelSelection";

const projectId = ProjectId.make("project-1");
const SETTINGS = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    ...DEFAULT_SERVER_SETTINGS.providerInstances,
    antigravity: { driver: "antigravity", enabled: true },
  },
};

const effort = (ids: ReadonlyArray<string>, id = "effort") => ({
  id,
  label: "Effort",
  type: "select" as const,
  options: ids.map((option) => ({ id: option, label: option, isDefault: option === "high" })),
});
const toggle = (id: string) => ({ id, label: id, type: "boolean" as const });

const CODEX_CAPS: ModelCapabilities = {
  optionDescriptors: [effort(["minimal", "low", "medium", "high", "xhigh"], "reasoningEffort")],
};
const CLAUDE_CAPS: ModelCapabilities = {
  optionDescriptors: [effort(["low", "medium", "high", "max"]), toggle("thinking")],
};
const GEMINI_CAPS: ModelCapabilities = {
  optionDescriptors: [{ ...effort(["auto", "high", "low"], "thought_level"), role: "reasoning" }],
};

const provider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<readonly [string, ModelCapabilities | null]>,
  overrides: Record<string, unknown> = {},
) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: models.map(([slug, capabilities]) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities,
  })),
  ...overrides,
});

const config = (
  providers: ReadonlyArray<ReturnType<typeof provider>>,
  extra: { readonly voiceCompanionSideChats?: boolean; readonly managedPolicy?: unknown } = {},
) =>
  ({
    environment: {
      capabilities: { voiceCompanionSideChats: extra.voiceCompanionSideChats ?? true },
    },
    settings: SETTINGS,
    providers,
    ...(extra.managedPolicy ? { managedPolicy: extra.managedPolicy } : {}),
  }) as unknown as ServerConfig;

const opusParent: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-5",
  options: [
    { id: "effort", value: "max" },
    { id: "thinking", value: true },
  ],
};

const resolve = (serverConfig: ServerConfig, parentSelection = opusParent) =>
  resolveVoiceCompanionModelSelection({ serverConfig, parentSelection, projectId });

describe("resolveVoiceCompanionModelSelection", () => {
  const codex = provider("codex", "codex", [
    ["gpt-6-astra", CODEX_CAPS],
    ["gpt-6-luna", CODEX_CAPS],
  ]);
  const claude = provider("claudeAgent", "claudeAgent", [
    ["claude-haiku-5-5", CLAUDE_CAPS],
    ["claude-sonnet-5-5", CLAUDE_CAPS],
    ["claude-opus-5-5", CLAUDE_CAPS],
  ]);
  const antigravity = provider("antigravity", "antigravity", [["gemini-4-neon", GEMINI_CAPS]]);

  it("prefers Luna at its lowest reasoning, without the parent's Claude options", () => {
    expect(resolve(config([claude, codex]))).toEqual({
      instanceId: "codex",
      model: "gpt-6-luna",
      options: [{ id: "reasoningEffort", value: "minimal" }],
    });
  });

  it("falls to Sonnet at low effort with thinking off, never Haiku", () => {
    expect(resolve(config([claude]))).toEqual({
      instanceId: "claudeAgent",
      model: "claude-sonnet-5-5",
      options: [
        { id: "effort", value: "low" },
        { id: "thinking", value: false },
      ],
    });
  });

  it("uses Antigravity's lowest thought level, skipping auto", () => {
    expect(resolve(config([antigravity]))).toEqual({
      instanceId: "antigravity",
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "low" }],
    });
  });

  it("skips providers that are not ready, disabled for the project, or disallowed by policy", () => {
    const projectSettings = {
      ...SETTINGS,
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { claudeAgent: { enabled: false } } },
      },
    };
    const serverConfig = {
      ...config(
        [
          provider("codex", "codex", [["gpt-6-luna", CODEX_CAPS]], { status: "error" }),
          claude,
          antigravity,
        ],
        {
          managedPolicy: { limits: { providers: { allowedDrivers: ["claudeAgent", "codex"] } } },
        },
      ),
      settings: projectSettings,
    } as unknown as ServerConfig;
    expect(resolve(serverConfig)).toEqual({
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
      options: [
        { id: "effort", value: "low" },
        { id: "thinking", value: false },
      ],
    });
  });

  it("keeps the parent's model on a server that still native-forks", () => {
    expect(resolve(config([claude, codex], { voiceCompanionSideChats: false }))).toEqual({
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
      options: [
        { id: "effort", value: "low" },
        { id: "thinking", value: false },
      ],
    });
  });
});
