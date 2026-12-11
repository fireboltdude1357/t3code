import { part, plural, T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reloadMobileFeatureFlags } from "./featureFlags";
import { getPostHogSessionId, getPostHogSessionReplayUrl, posthogConfig } from "./posthog";

type FlagReloadState =
  | { readonly status: "idle" | "loading" | "failed" }
  | { readonly status: "loaded"; readonly count: number };

export function SessionRecordingDiagnosticsSection() {
  const gt = useGT();
  // Read on mount; the copy action reads the session again in case it rotated.
  const [sessionId] = useState(getPostHogSessionId);
  const [copied, setCopied] = useState(false);
  const [flags, setFlags] = useState<FlagReloadState>({ status: "idle" });
  const linksToReplay = posthogConfig?.projectId != null;

  const copySession = async () => {
    const value = getPostHogSessionReplayUrl() ?? getPostHogSessionId();
    if (!value) return;
    const ok = await tryCopyTextWithHaptic(value, { target: "session recording" });
    if (ok) setCopied(true);
  };

  const reloadFlags = async () => {
    setFlags({ status: "loading" });
    const loaded = await reloadMobileFeatureFlags().catch((error: unknown) => {
      console.warn("[diagnostics] could not reload feature flags", error);
      return null;
    });
    setFlags(
      loaded && !loaded.errorsLoading
        ? { status: "loaded", count: loaded.flags.length }
        : { status: "failed" },
    );
  };

  const copyLabel = copied
    ? gt`Copied`
    : linksToReplay
      ? gt`Copy session replay link`
      : gt`Copy session ID`;
  const flagsDetail =
    flags.status === "loaded"
      ? gt`${plural({ count: flags.count }, { one: part`${{ count: flags.count }} active flag`, other: part`${{ count: flags.count }} active flags` })}`
      : flags.status === "failed"
        ? gt`Couldn't reload`
        : undefined;

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Session recording`}>
        <SettingsActionRow
          icon={copied ? "checkmark" : linksToReplay ? "link" : "doc.on.doc"}
          label={copyLabel}
          description={sessionId ?? gt`No active session`}
          disabled={!sessionId}
          onPress={() => void copySession()}
        />
        <SettingsActionRow
          icon={flags.status === "failed" ? "exclamationmark.triangle" : "arrow.clockwise"}
          label={gt`Reload feature flags`}
          detail={flagsDetail}
          loading={flags.status === "loading"}
          onPress={() => void reloadFlags()}
        />
      </SettingsSection>
      <Text className="px-2 text-sm leading-normal text-foreground-muted">
        <T>
          This build records sessions for the T3 Code team, including the screen, taps, and console
          logs. Share the link when you report a bug so the team can watch what happened.
        </T>
      </Text>
    </View>
  );
}
