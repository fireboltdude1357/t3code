import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import type {
  ModelCapabilities,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import {
  buildExplicitProviderOptionSelectionsFromDescriptors,
  getProviderOptionDescriptors,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";

type ServerProvider = ServerConfig["providers"][number];

/**
 * Fast conversational models a digest-only companion prefers, in order. Haiku is left out on
 * purpose: the user does not run agents on it.
 */
const FAST_COMPANION_MODELS: ReadonlyArray<{
  readonly driver: string;
  readonly models: ReadonlyArray<string>;
}> = [
  { driver: "codex", models: ["gpt-6-luna", "gpt-5.4-mini", "gpt-6-astra"] },
  { driver: "claudeAgent", models: ["claude-sonnet-5-5"] },
  { driver: "antigravity", models: ["gemini-3.8-flash-low", "gemini-4-hydrogen", "gemini-4-neon"] },
];

const REASONING_IDS = new Set(["effort", "reasoningEffort", "thought_level"]);
const LOWEST_REASONING = ["none", "minimal", "low"];
const NOT_A_LEVEL = new Set(["auto", "default", "t3:default"]);
const THINKING_TOGGLES = new Set(["thinking", "ultracode"]);

function lowestOption(descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>) {
  const levels = descriptor.options.filter((option) => !NOT_A_LEVEL.has(option.id));
  return (
    LOWEST_REASONING.find((id) => levels.some((option) => option.id === id)) ??
    levels[0]?.id ??
    descriptor.options[0]?.id
  );
}

function lowestReasoningOverride(
  descriptor: ProviderOptionDescriptor,
): ProviderOptionSelection | null {
  if (descriptor.type === "boolean") {
    return THINKING_TOGGLES.has(descriptor.id) ? { id: descriptor.id, value: false } : null;
  }
  if (descriptor.role !== "reasoning" && !REASONING_IDS.has(descriptor.id)) return null;
  const value = lowestOption(descriptor);
  return value === undefined ? null : { id: descriptor.id, value };
}

/**
 * `selection` at its model's lowest reasoning with thinking off. Other options it states are kept
 * only where that model's own descriptors accept them; `capabilities` null leaves them as they are.
 */
export function withLowestReasoningOptions(
  selection: ModelSelection,
  capabilities: ModelCapabilities | null,
): ModelSelection {
  if (capabilities === null) return selection;
  const { options: _options, ...base } = selection;
  const overrides = (capabilities.optionDescriptors ?? []).flatMap(
    (descriptor) => lowestReasoningOverride(descriptor) ?? [],
  );
  const overridden = new Set(overrides.map(({ id }) => id));
  const selections = [
    ...(selection.options ?? []).filter(({ id }) => !overridden.has(id)),
    ...overrides,
  ];
  const descriptors = getProviderOptionDescriptors({ caps: capabilities, selections });
  const options = withImplicitFastModeDefault(
    capabilities,
    buildExplicitProviderOptionSelectionsFromDescriptors(descriptors, selections),
  );
  return options && options.length > 0 ? { ...base, options: [...options] } : base;
}

const offersModel = (provider: ServerProvider, model: string) =>
  provider.models.find((entry) => entry.slug === model || entry.aliases?.includes(model));

function isUsable(
  serverConfig: ServerConfig,
  provider: ServerProvider,
  projectId: ProjectId | null,
): boolean {
  if (provider.status !== "ready") return false;
  if (!isManagedDriverAllowed(serverConfig.managedPolicy, provider.driver)) return false;
  return serverConfig.settings
    ? resolveProjectProviderInstanceEnabled(serverConfig.settings, projectId, provider.instanceId)
    : provider.enabled;
}

/**
 * The model Voice Mode's companion runs on. A server with digest-only companion side chats gets
 * the fastest usable conversational model; an older server native-forks the parent, so the
 * parent's own model stays and only its reasoning drops.
 */
export function resolveVoiceCompanionModelSelection(input: {
  readonly serverConfig: ServerConfig | null | undefined;
  readonly parentSelection: ModelSelection;
  readonly projectId: ProjectId | null;
}): ModelSelection {
  const { serverConfig, parentSelection, projectId } = input;
  const parentCapabilities =
    serverConfig?.providers
      .filter((provider) => provider.instanceId === parentSelection.instanceId)
      .map((provider) => offersModel(provider, parentSelection.model)?.capabilities ?? null)
      .find((capabilities) => capabilities !== null) ?? null;
  const parentFallback = withLowestReasoningOptions(parentSelection, parentCapabilities);
  if (serverConfig?.environment.capabilities.voiceCompanionSideChats !== true) {
    return parentFallback;
  }
  const usable = serverConfig.providers.filter((provider) =>
    isUsable(serverConfig, provider, projectId),
  );
  for (const { driver, models } of FAST_COMPANION_MODELS) {
    const instances = usable.filter((provider) => provider.driver === driver);
    for (const model of models) {
      for (const provider of instances) {
        const entry = offersModel(provider, model);
        if (entry === undefined) continue;
        const sameModel =
          provider.instanceId === parentSelection.instanceId &&
          entry.slug === parentSelection.model;
        return withLowestReasoningOptions(
          sameModel ? parentSelection : { instanceId: provider.instanceId, model: entry.slug },
          entry.capabilities,
        );
      }
    }
  }
  return parentFallback;
}
