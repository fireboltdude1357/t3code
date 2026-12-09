import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useKeepAwake } from "expo-keep-awake";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { memo, useEffect, useSyncExternalStore } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { readAloudController } from "../read-aloud/playback";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  resolveThreadVoiceTapAction,
  type ParentVoiceStatus,
  type ThreadVoiceEffectiveStatus,
  type ThreadVoiceTapAction,
} from "./threadVoiceModel";
import { threadVoiceOwnerKey } from "./threadVoiceController";
import { useThreadVoice } from "./threadVoiceRuntime";

const STATUS_TITLES = {
  starting: msg("Starting"),
  idle: msg("Tap to talk"),
  ready: msg("Tap to talk"),
  listening: msg("Listening"),
  transcribing: msg("Transcribing"),
  queued: msg("Waiting for signal"),
  thinking: msg("Thinking"),
  speaking: msg("Speaking"),
  paused: msg("Paused"),
  error: msg("Tap to try again"),
} satisfies Record<ThreadVoiceEffectiveStatus, string>;

const PARENT_STATUS_LABELS = {
  running: msg("Main thread running"),
  "needs-input": msg("Main thread needs input"),
  idle: msg("Main thread idle"),
  error: msg("Main thread stopped"),
} satisfies Record<ParentVoiceStatus, string>;

const PRIMARY_LABELS = {
  "start-recording": msg("Tap to talk"),
  "stop-recording": msg("Stop recording"),
  "interrupt-and-record": msg("Interrupt and talk"),
} satisfies Record<Exclude<ThreadVoiceTapAction, "none">, string>;

export function useThreadVoiceLabels() {
  const m = useMessages();
  return {
    status: (status: ThreadVoiceEffectiveStatus) => m(STATUS_TITLES[status]),
    primary: (action: Exclude<ThreadVoiceTapAction, "none">) => m(PRIMARY_LABELS[action]),
    parentStatus: (status: ParentVoiceStatus | null) =>
      status === null ? null : m(PARENT_STATUS_LABELS[status]),
  };
}

const BUSY_STATUSES = new Set<ThreadVoiceEffectiveStatus>([
  "starting",
  "transcribing",
  "queued",
  "thinking",
]);

const PRIMARY_ICONS: Partial<Record<ThreadVoiceEffectiveStatus, AppSymbolName>> = {
  listening: "stop.fill",
  error: "arrow.clockwise",
};

/**
 * Eyes-off Voice Mode for a thread: the companion's latest TL;DR in large type and one big
 * button to talk. Closing it only minimizes; Voice Mode keeps running until End.
 */
export function ThreadVoiceSheet(
  _props: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly threadId: ThreadId }>,
) {
  useKeepAwake("thread-voice");
  const gt = useGT();
  const labels = useThreadVoiceLabels();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const { controller, view } = useThreadVoice();
  const voiceInput = useGlobalVoiceInput();
  const { session, status } = view;
  const ownerKey = session === null ? null : threadVoiceOwnerKey(session.parent);
  const voiceSession = voiceInput.session;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks Voice Mode's recording as shown here, so the app-wide dictation pill stays hidden until the sheet is minimized
  useEffect(() => {
    if (ownerKey === null) return;
    voiceSession.setOwnerFocused(ownerKey, true);
    return () => voiceSession.setOwnerFocused(ownerKey, false);
  }, [ownerKey, voiceSession]);
  const openLinkedThread = useOpenLinkedThread();
  const busy = BUSY_STATUSES.has(status);
  const action = resolveThreadVoiceTapAction(status);
  const disabled = session === null || action === "none" || view.micBusyElsewhere;
  const primaryLabel =
    status === "error"
      ? gt`Retry`
      : action === "none"
        ? labels.status(status)
        : labels.primary(action);
  const { sideChatRef, companionStatus } = view;
  const companionNotice =
    companionStatus === "needs-input"
      ? gt`The voice chat needs your approval or input.`
      : companionStatus === "error"
        ? gt`The voice chat stopped with an error.`
        : null;
  const minimize = () => navigation.goBack();
  const end = () => {
    navigation.goBack();
    controller.end();
  };
  const openVoiceChat = () => {
    if (sideChatRef === null) return;
    navigation.goBack();
    openLinkedThread(sideChatRef);
  };
  const tap = () => {
    if (disabled) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    void controller.tap();
  };
  const confirmNewChat = () =>
    Dialog.confirm({
      title: gt`Start a new voice chat?`,
      message: gt`The next TL;DR starts fresh. The old voice chat stays in the thread's side chats.`,
      confirmText: gt`New chat`,
      onConfirm: () => void controller.reset(),
    });
  const elapsed = voiceInput.elapsedSeconds;
  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        presentation="native"
        title={view.parentTitle ?? gt`Voice Mode`}
        subtitle={labels.parentStatus(view.parentStatus) ?? undefined}
        accessibilityLabel={gt`Minimize Voice Mode`}
        onClose={minimize}
        actions={
          session
            ? [
                {
                  accessibilityLabel: gt`New voice chat`,
                  icon: "plus.bubble",
                  onPress: confirmNewChat,
                },
              ]
            : []
        }
      />
      <ScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="never"
        contentContainerClassName="gap-3 px-6 pb-4"
        contentContainerStyle={{ paddingTop: barOverlap + 16 }}
      >
        {session?.lastUserTranscript ? (
          <Text className="text-base text-foreground-muted" numberOfLines={2}>
            {gt`You said: ${{ transcript: session.lastUserTranscript }}`}
          </Text>
        ) : null}
        {session?.lastCompanionText ? (
          <Text className="font-t3-medium text-2xl leading-9 text-foreground" selectable>
            {session.lastCompanionText}
          </Text>
        ) : session ? (
          <T>
            <Text className="text-2xl leading-9 text-foreground-muted">
              Getting a TL;DR of this thread…
            </Text>
          </T>
        ) : (
          <T>
            <Text className="text-2xl leading-9 text-foreground-muted">Voice Mode is off.</Text>
          </T>
        )}
        {view.error ? <Text className="text-base text-danger-foreground">{view.error}</Text> : null}
        {companionNotice ? (
          <Text className="text-base text-foreground-secondary">{companionNotice}</Text>
        ) : null}
        {view.micBusyElsewhere ? (
          <T>
            <Text className="text-base text-foreground-secondary">
              Another dictation is using the microphone.
            </Text>
          </T>
        ) : null}
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={primaryLabel}
        accessibilityState={{ busy, disabled }}
        disabled={disabled}
        className="items-center gap-4 py-6"
        onPress={tap}
      >
        <View className="items-center">
          <Text className="font-t3-bold text-2xl text-foreground">{labels.status(status)}</Text>
          {status === "speaking" ? (
            <T>
              <Text className="text-sm text-foreground-secondary">Tap to talk</Text>
            </T>
          ) : null}
        </View>
        <View
          className={cn(
            "size-[156px] items-center justify-center rounded-full",
            status === "listening"
              ? "border border-danger-border bg-danger"
              : busy
                ? "border border-secondary-border bg-grouped-card"
                : "bg-foreground",
          )}
        >
          {busy ? (
            <AppActivityIndicator size="large" colorClassName="accent-foreground-muted" />
          ) : (
            <SymbolView
              name={PRIMARY_ICONS[status] ?? "mic"}
              size={56}
              tintColorClassName={
                status === "listening" ? "accent-danger-foreground" : "accent-screen"
              }
              type="monochrome"
            />
          )}
        </View>
        <View className="h-10 flex-row items-center gap-3">
          {status === "listening" || status === "speaking" ? (
            <ThreadVoiceLevels status={status} recordingLevels={voiceInput.audioLevels} />
          ) : null}
          {status === "listening" ? (
            <Text className="font-t3-medium text-lg tabular-nums text-foreground-secondary">
              {clock}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <View
        className="flex-row justify-center gap-3 px-6"
        style={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
      >
        {companionNotice && sideChatRef ? (
          <VoicePill label={gt`Open voice chat`} icon="bubble.left" onPress={openVoiceChat} />
        ) : null}
        {view.microphoneBlocked ? (
          <VoicePill
            label={gt`Open settings`}
            icon="gearshape"
            onPress={() => void Linking.openSettings()}
          />
        ) : null}
        {status === "speaking" ? (
          <VoicePill label={gt`Pause`} icon="pause.fill" onPress={controller.pause} />
        ) : status === "paused" ? (
          <VoicePill label={gt`Resume`} icon="play.fill" onPress={controller.resume} />
        ) : status === "listening" || status === "transcribing" ? (
          <VoicePill label={gt`Cancel`} icon="xmark" onPress={controller.cancelRecording} />
        ) : session?.lastCompanionText && !busy ? (
          <VoicePill label={gt`Replay`} icon="arrow.clockwise" onPress={controller.replay} />
        ) : null}
        <VoicePill
          label={gt({ context: "verb, ends Voice Mode" })`End`}
          icon="stop.fill"
          tone="danger"
          onPress={end}
        />
      </View>
    </View>
  );
}

function VoicePill(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly tone?: "danger";
  readonly onPress: () => void;
}) {
  const danger = props.tone === "danger";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      className={cn(
        "min-h-14 flex-1 flex-row items-center justify-center gap-2 rounded-full border px-5 active:opacity-70",
        danger ? "border-danger-border bg-danger" : "border-secondary-border bg-grouped-card",
      )}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={18}
        tintColorClassName={danger ? "accent-danger-foreground" : "accent-secondary-foreground"}
        type="monochrome"
      />
      <Text
        className={cn(
          "font-t3-medium text-lg",
          danger ? "text-danger-foreground" : "text-secondary-foreground",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

const LEVEL_BAR_COUNT = 28;
const LEVEL_BAR_IDS = Array.from({ length: LEVEL_BAR_COUNT }, (_, index) => String(index));
const SILENT_LEVELS: ReadonlyArray<number> = Array<number>(LEVEL_BAR_COUNT).fill(0);
const LEVEL_TIMING = { duration: 100, easing: Easing.out(Easing.quad) };

/** Live loudness of the user while listening, or of the reply while it is spoken. */
const ThreadVoiceLevels = memo(function ThreadVoiceLevels(props: {
  readonly status: ThreadVoiceEffectiveStatus;
  readonly recordingLevels: SharedValue<ReadonlyArray<number>>;
}) {
  const { status, recordingLevels } = props;
  const speaking = useSharedValue(SILENT_LEVELS);
  const playing = useSyncExternalStore(
    readAloudController.subscribe,
    () => readAloudController.getSnapshot().status === "playing",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds the reply's loudness to a shared value, which moves the bars without re-rendering
  useEffect(() => {
    if (status !== "speaking") return;
    let history = SILENT_LEVELS;
    return readAloudController.subscribeLevel((level) => {
      history = [...history.slice(1), level];
      speaking.set(history);
    });
  }, [speaking, status]);
  const listening = status === "listening";
  const showSpeech = status === "speaking" && playing;
  const levels = useDerivedValue(() => {
    if (listening) return recordingLevels.value.slice(-LEVEL_BAR_COUNT);
    return showSpeech ? speaking.value : SILENT_LEVELS;
  });
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="h-10 flex-row items-center gap-1"
    >
      {LEVEL_BAR_IDS.map((id, index) => (
        <LevelBar key={id} levels={levels} index={index} />
      ))}
    </View>
  );
});

const LevelBar = memo(function LevelBar(props: {
  readonly levels: SharedValue<ReadonlyArray<number>>;
  readonly index: number;
}) {
  const { levels, index } = props;
  const reducedMotion = useReducedMotion();
  const style = useAnimatedStyle(() => {
    const level = levels.value[index] ?? 0;
    return {
      opacity: withTiming(0.3 + level * 0.6, LEVEL_TIMING),
      transform: [
        { scaleY: reducedMotion ? 0.4 : withTiming(Math.max(0.15, level), LEVEL_TIMING) },
      ],
    };
  });
  return <Animated.View className="h-10 w-1 rounded-full bg-foreground" style={style} />;
});
