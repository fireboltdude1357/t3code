import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_PROVIDER_INTERACTION_MODE } from "@t3tools/contracts/providerPolicy";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import * as Option from "effect/Option";
import * as Haptics from "expo-haptics";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, getMessages, mSource, msg } from "gt-react-native";
import { useSyncExternalStore } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentShell } from "../../state/shell";
import {
  clearThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import { enqueueThreadOutboxMessage, threadOutboxManager } from "../../state/thread-outbox";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { readAloudController, warmReadAloud } from "../read-aloud/playback";
import { waitForThreadShell } from "../threads/threadForkNavigation";
import { retryingQueuedMessageIdsAtom } from "../../state/use-thread-outbox";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";
import {
  createThreadVoiceController,
  type ThreadVoiceCue,
  type ThreadVoiceEvent,
  type ThreadVoiceSettings,
} from "./threadVoiceController";
import {
  extractCompanionVoiceSnapshot,
  extractParentVoiceSnapshot,
  latestCompletedReply,
  type CompanionVoiceStatus,
  type ThreadVoiceParent,
} from "./threadVoiceModel";
import { threadVoiceStorage } from "./threadVoiceStorage";

const scoped = (ref: ThreadVoiceParent) => scopeThreadRef(ref.environmentId, ref.threadId);
const DETAIL_TIMEOUT_MS = 10_000;

const CUES = {
  "microphone-blocked": msg("Microphone access is blocked in Settings."),
  "companion-needs-you": msg("The voice chat needs you when parked."),
  snag: msg("Voice Mode hit a snag. Tap to try again."),
} satisfies Record<ThreadVoiceCue, string>;

let openedAt = 0;

// Cue and error text are read synchronously, so they use the last messages getMessages resolved.
let latestMessages: M = mSource;
async function currentMessages(): Promise<M> {
  latestMessages = await getMessages();
  return latestMessages;
}

/** Buzzes when the user's words go out or something fails; logs timings in development. */
function onThreadVoiceEvent(event: ThreadVoiceEvent) {
  if (event.type === "sent" && event.kind === "user") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  } else if (event.type === "error") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  }
  if (!__DEV__) return;
  if (event.type === "open") openedAt = Date.now();
  const label = event.type === "sent" ? `sent ${event.kind}` : event.type;
  console.debug("[thread-voice]", label, `${Date.now() - openedAt}ms`);
}

/** Resolves once a thread's messages have loaded, from cache or the server, or it is deleted. */
function waitForThreadDetail(ref: ThreadVoiceParent): Promise<"loaded" | "deleted" | "timeout"> {
  const atom = environmentThreadDetails.stateAtom(scoped(ref));
  return new Promise((resolve) => {
    let settled = false;
    let release: (() => void) | null = null;
    const finish = (result: "loaded" | "deleted" | "timeout") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      release?.();
      resolve(result);
    };
    const check = () => {
      const detail = appAtomRegistry.get(atom);
      if (detail.status === "deleted") finish("deleted");
      else if (Option.isSome(detail.data)) finish("loaded");
    };
    const timer = setTimeout(() => finish("timeout"), DETAIL_TIMEOUT_MS);
    // Subscribing mounts the thread, which starts loading it.
    release = appAtomRegistry.subscribe(atom, check);
    if (settled) release();
    else check();
  });
}

async function lookUpSideChat(
  ref: ThreadVoiceParent,
  options?: { readonly voiceCompanion?: boolean },
): Promise<boolean> {
  const m = await currentMessages();
  const cannotTell = () =>
    new Error(m(msg("Voice Mode could not reach its chat. Try again when you have signal.")));
  const matchesCompanion = () => {
    const thread = appAtomRegistry.get(environmentThreadDetails.threadAtom(scoped(ref)));
    if (thread === null || thread.projection.thread.deletedAt !== null) return false;
    return options?.voiceCompanion === true
      ? thread.projection.thread.lineage.voiceCompanion === true
      : true;
  };
  if (await waitForThreadShell(scoped(ref))) {
    const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(scoped(ref)));
    if (shell !== null && shell.deletedAt !== null) return false;
    const detail = await waitForThreadDetail(ref);
    if (detail === "timeout") throw cannotTell();
    return detail === "loaded" && matchesCompanion();
  }
  // An archived side chat is absent from the active shell even when the environment is live;
  // check its detail projection before declaring it deleted.
  const detail = await waitForThreadDetail(ref);
  if (detail === "deleted") return false;
  if (detail === "loaded") return matchesCompanion();
  throw cannotTell();
}

export const threadVoiceAtom = Atom.make((get) => {
  const registry = get.registry;
  const { session } = get(voiceInputAtom);
  void currentMessages();
  const readThread = (ref: ThreadVoiceParent) => {
    const shell = registry.get(environmentThreadShells.threadShellAtom(scoped(ref)));
    const thread = registry.get(environmentThreadDetails.threadAtom(scoped(ref)));
    return shell === null ? null : { shell, messages: thread?.projection.messages ?? [] };
  };
  const controller = createThreadVoiceController({
    storage: threadVoiceStorage,
    threads: {
      readParent: (ref) => {
        const thread = readThread(ref);
        return thread === null
          ? null
          : extractParentVoiceSnapshot({
              ...thread,
              pendingRequests: registry.get(
                environmentThreadDetails.pendingRequestsAtom(scoped(ref)),
              ),
            });
      },
      readCompanion: (ref) => {
        const thread = readThread(ref);
        if (thread !== null) return extractCompanionVoiceSnapshot(thread);
        const detail = registry.get(environmentThreadDetails.threadAtom(scoped(ref)));
        if (detail === null) return null;
        const { projection } = detail;
        const latestRun = projection.runs.at(-1) ?? null;
        const hasPending = projection.runtimeRequests.some((req) => req.status === "pending");
        const status: CompanionVoiceStatus = hasPending
          ? "needs-input"
          : latestRun?.status === "running" ||
              latestRun?.status === "queued" ||
              latestRun?.status === "starting" ||
              latestRun?.status === "waiting"
            ? "working"
            : latestRun?.status === "failed"
              ? "error"
              : "idle";
        return {
          status,
          latestReply: latestCompletedReply(projection.messages),
          latestRunId: latestRun?.id ?? null,
        };
      },
      sideChatExists: lookUpSideChat,
      // Structure changes when a message finishes streaming; streamed text alone is not a change.
      watch: (ref, onChange) => {
        const releases = [
          registry.subscribe(environmentThreadShells.threadShellAtom(scoped(ref)), onChange),
          registry.subscribe(environmentThreadDetails.quietThreadAtom(scoped(ref)), onChange),
          registry.subscribe(environmentThreadDetails.pendingRequestsAtom(scoped(ref)), onChange),
          registry.subscribe(environmentShell.statusAtom(ref.environmentId), onChange),
        ];
        return () => {
          for (const release of releases) release();
        };
      },
      forkSideChat: async (parent, { voiceCompanion }) => {
        const threadId = ThreadId.make(uuidv4());
        const m = await currentMessages();
        const fork = await runAtomCommand(
          registry,
          threadEnvironment.forkSideChat,
          {
            environmentId: parent.environmentId,
            input: {
              commandId: CommandId.make(uuidv4()),
              sourceThreadId: parent.threadId,
              targetThreadId: threadId,
              title: m(msg("Voice Mode")),
              creationSource: "mobile",
              ...(voiceCompanion ? { voiceCompanion: true } : {}),
            },
          },
          { reportFailure: false },
        );
        if (fork._tag === "Failure") throw squashAtomCommandFailure(fork);
        if (!(await waitForThreadShell(scoped({ ...parent, threadId })))) {
          throw new Error(m(msg("The voice chat was created, but it did not reach this device.")));
        }
        return threadId;
      },
      send: async (ref, text, settings) => {
        const messageId = MessageId.make(uuidv4());
        await enqueueThreadOutboxMessage({
          environmentId: ref.environmentId,
          threadId: ref.threadId,
          messageId,
          commandId: CommandId.make(uuidv4()),
          text,
          restoreToDraft: false,
          attachments: [],
          modelSelection: settings.modelSelection,
          runtimeMode: settings.runtimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          dispatchMode: "queue",
          createdAt: new Date().toISOString(),
        });
        return messageId;
      },
      delivery: (ref, messageId) => {
        const rejection =
          registry.get(threadComposerErrorsAtom)[scopedThreadKey(ref.environmentId, ref.threadId)];
        if (rejection?.messageId === messageId) {
          return { status: "rejected", error: rejection.message };
        }
        const queued = Object.values(
          registry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom),
        ).some((queue) => queue.some((message) => message.messageId === messageId));
        if (!queued) return { status: "delivered" };
        const offline =
          registry.get(retryingQueuedMessageIdsAtom)[messageId] === true ||
          registry.get(environmentShell.statusAtom(ref.environmentId)) !== "live";
        return { status: offline ? "offline" : "sending" };
      },
      clearRejection: (ref, messageId) =>
        clearThreadComposerError(scopedThreadKey(ref.environmentId, ref.threadId), messageId),
      watchOutbox: (onChange) => {
        const releases = [
          registry.subscribe(threadOutboxManager.queuedMessagesByThreadKeyAtom, onChange),
          registry.subscribe(retryingQueuedMessageIdsAtom, onChange),
          registry.subscribe(threadComposerErrorsAtom, onChange),
        ];
        return () => {
          for (const release of releases) release();
        };
      },
    },
    voiceInput: {
      start: (target) => session.start(target),
      stop: () => void session.controller.stop(),
      cancel: (ownerKey) => session.cancel(ownerKey),
      getSnapshot: session.getSnapshot,
      subscribe: session.subscribe,
    },
    readAloud: readAloudController,
    readAloudSettings: () => {
      const preferences = registry.get(mobilePreferencesAtom);
      return AsyncResult.isSuccess(preferences)
        ? (preferences.value.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS)
        : DEFAULT_READ_ALOUD_SETTINGS;
    },
    warmReadAloud,
    cueText: (cue) => latestMessages(CUES[cue]),
    onEvent: onThreadVoiceEvent,
    describeError: (error) =>
      errorDisplayMessage(error, latestMessages) ??
      latestMessages(msg("Voice Mode could not start its chat.")),
  });
  get.addFinalizer(() => controller.end());
  return controller;
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:thread-voice"));

export function useThreadVoice() {
  const controller = useAtomValue(threadVoiceAtom);
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return { controller, view };
}

/** Starts or rejoins Voice Mode for `parent`; the caller shows the Voice Mode sheet. */
export function openThreadVoiceMode(parent: ThreadVoiceParent, settings: ThreadVoiceSettings) {
  void appAtomRegistry.get(threadVoiceAtom).open(parent, settings);
}
