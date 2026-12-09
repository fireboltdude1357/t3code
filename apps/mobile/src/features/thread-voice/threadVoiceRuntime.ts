import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_READ_ALOUD_SETTINGS,
  MessageId,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react-native";
import { useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { enqueueThreadOutboxMessage, threadOutboxManager } from "../../state/thread-outbox";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { readAloudController } from "../read-aloud/playback";
import { waitForThreadShell } from "../threads/threadForkNavigation";
import { voiceInputAtom } from "../voice-input/VoiceInputProvider";
import { createThreadVoiceController, type ThreadVoiceSettings } from "./threadVoiceController";
import {
  extractCompanionVoiceSnapshot,
  extractParentVoiceSnapshot,
  type ThreadVoiceParent,
} from "./threadVoiceModel";
import { threadVoiceStorage } from "./threadVoiceStorage";

const scoped = (ref: ThreadVoiceParent) => scopeThreadRef(ref.environmentId, ref.threadId);

export const threadVoiceAtom = Atom.make((get) => {
  const registry = get.registry;
  const { session } = get(voiceInputAtom);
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
        return thread === null ? null : extractCompanionVoiceSnapshot(thread);
      },
      sideChatExists: (ref) => waitForThreadShell(scoped(ref)),
      // Structure changes when a message finishes streaming; streamed text alone is not a change.
      watch: (ref, onChange) => {
        const releases = [
          registry.subscribe(environmentThreadShells.threadShellAtom(scoped(ref)), onChange),
          registry.subscribe(environmentThreadDetails.quietThreadAtom(scoped(ref)), onChange),
          registry.subscribe(environmentThreadDetails.pendingRequestsAtom(scoped(ref)), onChange),
        ];
        return () => {
          for (const release of releases) release();
        };
      },
      forkSideChat: async (parent) => {
        const threadId = ThreadId.make(uuidv4());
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
      isQueued: (messageId) =>
        Object.values(registry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)).some(
          (queue) => queue.some((message) => message.messageId === messageId),
        ),
      watchOutbox: (onChange) =>
        registry.subscribe(threadOutboxManager.queuedMessagesByThreadKeyAtom, onChange),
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
    describeError: (error) =>
      errorDisplayMessage(error, m) ?? m(msg("Voice Mode could not start its chat.")),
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
