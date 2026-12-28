import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import * as Updates from "expo-updates";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  ConnectionTracesSwitch,
  connectionTracesAvailable,
} from "../observability/ConnectionTracesSwitch";
import { crashReportingAvailable, setCrashReportsEnabled } from "../observability/observe";
import { posthogAvailable } from "../observability/posthog";
import { SessionRecordingDiagnosticsSection } from "../observability/SessionRecordingDiagnosticsSection";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { appIdentity } from "./app-identity";
import {
  formatStartupCrashReport,
  parseStartupCrashRecords,
  type StartupCrashRecord,
} from "./crash-log-model";
import {
  type ConnectionTimingRecord,
  connectionTimingLog,
  formatConnectionTimingReport,
  summarizeAttributes,
} from "./connection-timings-model";

const VISIBLE_TIMINGS = 50;

// expo-updates retains only seven days of logs.
const LOG_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type CrashLogState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "ready"; readonly records: ReadonlyArray<StartupCrashRecord> };

class CrashLogReadError extends Schema.TaggedError<CrashLogReadError>()("CrashLogReadError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Could not read the expo-updates log.";
  }
}

// Not kept alive: each visit to the screen re-reads the log.
const crashLogAtom = Atom.make(
  Effect.tryPromise({
    try: () => Updates.readLogEntriesAsync(LOG_WINDOW_MS),
    catch: (cause) => new CrashLogReadError({ cause }),
  }).pipe(
    Effect.map((entries): CrashLogState => ({
      status: "ready",
      records: parseStartupCrashRecords(entries),
    })),
    Effect.catch((error) =>
      Effect.logWarning("[diagnostics] could not read the expo-updates log", error).pipe(
        Effect.as<CrashLogState>({ status: "unavailable" }),
      ),
    ),
  ),
).pipe(Atom.withLabel("mobile:diagnostics-crash-log"));

const UNAVAILABLE_CRASH_LOG_ATOM = Atom.make(
  AsyncResult.success<CrashLogState>({ status: "unavailable" }),
);

function useCrashLogState(): CrashLogState {
  const result = useAtomValue(Updates.isEnabled ? crashLogAtom : UNAVAILABLE_CRASH_LOG_ATOM);
  return AsyncResult.isSuccess(result) ? result.value : { status: "loading" };
}

export function SettingsDiagnosticsRouteScreen() {
  const insets = useSafeAreaInsets();
  const state = useCrashLogState();
  const gt = useGT();
  const [copied, setCopied] = useState(false);

  const records = state.status === "ready" ? state.records : [];
  const copyReport = async () => {
    const ok = await tryCopyTextWithHaptic(formatStartupCrashReport(records, appIdentity()), {
      target: "crash report",
    });
    if (ok) setCopied(true);
  };

  return (
    <SettingsScreen title={gt`Diagnostics`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {crashReportingAvailable ? <CrashReportsSetting /> : null}
        {connectionTracesAvailable ? <ConnectionTracesSetting /> : null}
        {posthogAvailable ? <SessionRecordingDiagnosticsSection /> : null}

        <SettingsSection title={gt`Startup crashes`}>
          {state.status === "loading" ? (
            <View className="items-center gap-3 px-6 py-8">
              <AppActivityIndicator />
              <Text className="text-center text-sm text-foreground-muted">
                <T>Reading crash log…</T>
              </Text>
            </View>
          ) : state.status === "unavailable" ? (
            <EmptyState
              icon="exclamationmark.triangle"
              title={gt`Crash log unavailable`}
              detail={gt`Startup crash records are only kept in store and TestFlight builds.`}
            />
          ) : records.length === 0 ? (
            <EmptyState
              icon="checkmark.circle"
              title={gt`No startup crashes`}
              detail={gt`Nothing has taken the app down during launch in the last 7 days.`}
            />
          ) : (
            records.map((record, index) => (
              <CrashRow key={record.timestamp} record={record} first={index === 0} />
            ))
          )}
        </SettingsSection>

        <View className="gap-3">
          <SettingsSection title={gt`Actions`}>
            <SettingsActionRow
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? gt`Copied` : gt`Copy crash report`}
              disabled={state.status !== "ready"}
              onPress={() => void copyReport()}
            />
          </SettingsSection>
          <Text className="px-2 text-sm leading-normal text-foreground-muted">
            <T>
              Paste the report into a GitHub issue. It contains the app version, the JavaScript
              error message, and the component stack. Error messages can quote values from the app,
              so read it over before sharing.
            </T>
          </Text>
        </View>

        <ConnectionTimingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}

function CrashReportsSetting() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  // One change at a time, so a slow save never turns sending back on after a later opt-out.
  const [saving, setSaving] = useState(false);
  const gt = useGT();
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const enabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.crashReportsEnabled !== false
    : true;

  const change = (value: boolean) => {
    setSaving(true);
    // Sending stops before the save and starts only after it.
    if (!value) void setCrashReportsEnabled(false);
    savePreferences({ crashReportsEnabled: value })
      .then((result) => {
        if (result._tag === "Failure") {
          console.warn("[diagnostics] could not save the crash report setting", result.cause);
          return value ? undefined : setCrashReportsEnabled(true);
        }
        return value ? setCrashReportsEnabled(true) : undefined;
      })
      .catch((error: unknown) => {
        console.warn("[diagnostics] could not apply the crash report setting", error);
      })
      .finally(() => setSaving(false));
  };

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Crash reports`}>
        <SettingsSwitchRow
          icon="tray.and.arrow.up"
          label={gt`Send crash reports`}
          disabled={!ready || saving}
          value={enabled}
          onValueChange={change}
        />
      </SettingsSection>
      <Text className="px-2 text-sm leading-normal text-foreground-muted">
        <T>
          When the app crashes or hits an error, it sends the error message, the stack trace, the
          app version, and the device model and OS version to the T3 Code team. Each launch also
          sends startup timings. Reports carry a random ID for this install.
        </T>
      </Text>
    </View>
  );
}

function ConnectionTracesSetting() {
  const gt = useGT();
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Connection diagnostics`}>
        <ConnectionTracesSwitch />
      </SettingsSection>
      <Text className="px-2 text-sm leading-normal text-foreground-muted">
        {gt`When the app connects to a computer through ${{ product: "T3 Connect" }}, it sends the T3 Code team how long each step took, any error type, an ID for this app session, and the app version. Traces never include your threads, prompts, or code.`}
      </Text>
    </View>
  );
}

function EmptyState(props: {
  readonly icon: "exclamationmark.triangle" | "checkmark.circle" | "clock";
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <View className="items-center gap-2 px-6 py-8">
      <SymbolView
        name={props.icon}
        size={28}
        tintColorClassName="accent-icon"
        type="monochrome"
        weight="regular"
      />
      <Text className="text-center text-base text-foreground">{props.title}</Text>
      <Text className="text-center text-sm text-foreground-muted">{props.detail}</Text>
    </View>
  );
}

function CrashRow(props: { readonly record: StartupCrashRecord; readonly first: boolean }) {
  const { record } = props;
  return (
    <View className={props.first ? "gap-1.5 p-4" : "gap-1.5 border-t border-border-subtle p-4"}>
      <Text className="text-xs text-foreground-muted">
        {new Date(record.timestamp).toLocaleString()}
      </Text>
      <Text selectable className="text-base leading-snug text-danger-foreground">
        {record.description}
      </Text>
      {record.frames.length > 0 ? (
        <Text selectable className="font-mono text-xs leading-snug text-foreground-muted">
          {record.frames.slice(0, 4).join("\n")}
        </Text>
      ) : null}
    </View>
  );
}

function ConnectionTimingsSection() {
  const records = useSyncExternalStore(connectionTimingLog.subscribe, connectionTimingLog.records);
  const [copied, setCopied] = useState(false);

  const copyReport = async () => {
    const report = formatConnectionTimingReport(
      records,
      connectionTimingLog.labelFor,
      appIdentity(),
    );
    const ok = await tryCopyTextWithHaptic(report, { target: "connection report" });
    if (ok) setCopied(true);
  };

  return (
    <View className="gap-3">
      <SettingsSection title="Connection timings">
        {records.length === 0 ? (
          <EmptyState
            icon="clock"
            title="No connection timings yet"
            detail="Connecting to an environment, loading its threads, and opening a thread each add timings here."
          />
        ) : (
          records
            .slice(0, VISIBLE_TIMINGS)
            .map((record, index) => (
              <TimingRow key={record.spanId} record={record} first={index === 0} />
            ))
        )}
      </SettingsSection>
      <SettingsSection title="Timing actions">
        <SettingsActionRow
          icon={copied ? "checkmark" : "doc.on.doc"}
          label={copied ? "Copied" : "Copy connection report"}
          disabled={records.length === 0}
          onPress={() => void copyReport()}
        />
        <SettingsActionRow
          icon="trash"
          label="Clear timings"
          tone="danger"
          disabled={records.length === 0}
          onPress={() => {
            connectionTimingLog.clear();
            setCopied(false);
          }}
        />
      </SettingsSection>
      <Text className="px-2 text-sm leading-normal text-foreground-muted">
        This screen keeps the latest {connectionTimingLog.capacity} steps in memory until the app
        closes. Each step is also sent to the environment it is about, which saves it in its logs as
        client-timings.ndjson. Clearing timings clears only this screen. Search the server&apos;s
        trace log for an HTTP request&apos;s trace ID to find that request.
      </Text>
    </View>
  );
}

function TimingRow(props: { readonly record: ConnectionTimingRecord; readonly first: boolean }) {
  const { record } = props;
  const environment =
    record.environmentId === null ? null : connectionTimingLog.labelFor(record.environmentId);
  const detail = [
    environment,
    new Date(record.startedAtMs).toLocaleTimeString(),
    record.outcome === "ok" ? null : (record.failure ?? record.outcome),
    summarizeAttributes(record),
  ]
    .filter((part) => part !== null && part !== "")
    .join(" · ");
  return (
    <View
      className={props.first ? "gap-1 px-4 py-3" : "gap-1 border-t border-border-subtle px-4 py-3"}
    >
      <View className="flex-row items-baseline justify-between gap-3">
        <Text
          className={
            record.outcome === "failed"
              ? "text-base text-danger-foreground"
              : "text-base text-foreground"
          }
        >
          {record.phase.label}
        </Text>
        <Text className="font-mono text-sm text-foreground-muted">
          {formatDuration(record.durationMs)}
        </Text>
      </View>
      <Text selectable className="text-xs leading-snug text-foreground-muted">
        {detail}
      </Text>
    </View>
  );
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}
