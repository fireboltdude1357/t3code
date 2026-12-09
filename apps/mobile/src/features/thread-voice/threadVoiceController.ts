import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import type {
  MessageId,
  ModelSelection,
  ReadAloudSettings,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";
import type { VoiceInputTarget } from "../voice-input/voiceInputSession";
import {
  currentParentVoiceUpdate,
  detectParentVoiceUpdate,
  resolveThreadVoiceEffectiveStatus,
  resolveThreadVoiceReadAloudSettings,
  resolveThreadVoiceTapAction,
  sideChatOf,
  threadVoiceReducer,
  type CompanionVoiceSnapshot,
  type ParentVoiceSnapshot,
  type ParentVoiceStatus,
  type ParentVoiceUpdate,
  type ThreadVoiceAction,
  type ThreadVoiceEffectiveStatus,
  type ThreadVoiceParent,
  type ThreadVoiceSessionState,
} from "./threadVoiceModel";
import {
  buildVoiceBriefingPrompt,
  buildVoiceFollowUpPrompt,
  buildVoiceParentUpdatePrompt,
} from "./threadVoicePrompts";
import type { ThreadVoiceStorage } from "./threadVoiceStorage";

/** What the parent's composer would send, so the companion runs with the parent's permissions. */
export type ThreadVoiceSettings = {
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection: ModelSelection;
};

export type ThreadVoiceDependencies = {
  readonly storage: ThreadVoiceStorage;
  readonly threads: {
    readonly readParent: (ref: ThreadVoiceParent) => ParentVoiceSnapshot | null;
    readonly readCompanion: (ref: ThreadVoiceParent) => CompanionVoiceSnapshot | null;
    readonly sideChatExists: (ref: ThreadVoiceParent) => Promise<boolean>;
    /** Keeps the thread loaded and calls `onChange` when it changes; returns the release. */
    readonly watch: (ref: ThreadVoiceParent, onChange: () => void) => () => void;
    /** Rejects with a displayable error when the side chat could not start. */
    readonly forkSideChat: (parent: ThreadVoiceParent) => Promise<ThreadId>;
    /** Queues `text` in the durable outbox, which retries it until the server takes it. */
    readonly send: (
      ref: ThreadVoiceParent,
      text: string,
      settings: ThreadVoiceSettings,
    ) => Promise<MessageId>;
    readonly isQueued: (messageId: MessageId) => boolean;
    readonly watchOutbox: (onChange: () => void) => () => void;
  };
  readonly voiceInput: {
    readonly start: (target: VoiceInputTarget) => Promise<void>;
    readonly stop: () => void;
    readonly cancel: (ownerKey: string) => void;
    readonly getSnapshot: () => {
      readonly ownerKey: string | null;
      readonly state: VoiceInputState;
    };
    readonly subscribe: (listener: () => void) => () => void;
  };
  readonly readAloud: {
    readonly start: (id: string, text: string, settings: ReadAloudSettings) => Promise<void>;
    readonly stop: () => void;
    readonly pause: () => void;
    readonly resume: () => Promise<void>;
    readonly getSnapshot: () => ReadAloudState;
    readonly subscribe: (listener: () => void) => () => void;
  };
  readonly readAloudSettings: () => ReadAloudSettings;
  readonly describeError: (error: unknown) => string;
};

export type ThreadVoiceView = {
  readonly session: ThreadVoiceSessionState | null;
  readonly status: ThreadVoiceEffectiveStatus;
  readonly parentTitle: string | null;
  readonly parentStatus: ParentVoiceStatus | null;
  readonly error: string | null;
  /** Recording failed because the microphone is blocked; the fix is in system settings. */
  readonly microphoneBlocked: boolean;
};

const IDLE_VIEW: ThreadVoiceView = {
  session: null,
  status: "idle",
  parentTitle: null,
  parentStatus: null,
  error: null,
  microphoneBlocked: false,
};

const sameView = (left: ThreadVoiceView, right: ThreadVoiceView) =>
  left.session === right.session &&
  left.status === right.status &&
  left.parentTitle === right.parentTitle &&
  left.parentStatus === right.parentStatus &&
  left.error === right.error &&
  left.microphoneBlocked === right.microphoneBlocked;

const sameParent = (left: ThreadVoiceParent, right: ThreadVoiceParent) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

export const threadVoiceOwnerKey = (parent: ThreadVoiceParent) =>
  `thread-voice:${parent.environmentId}:${parent.threadId}`;

/** Read Aloud ids for Voice Mode replies; the thread's own Read Aloud bar ignores this prefix. */
export const threadVoiceReadId = (parent: ThreadVoiceParent, messageId: string) =>
  `${threadVoiceOwnerKey(parent)}:${messageId}`;

const USER_BUSY_PHASES = new Set<VoiceInputState["phase"]>([
  "preparing",
  "recording",
  "transcribing",
  "post-processing",
]);

/**
 * The app's one Voice Mode session: a companion side chat for one parent thread that hears the
 * user through voice input, speaks its replies through Read Aloud, and briefs the user whenever
 * the parent finishes a turn or asks for something. It outlives any screen.
 */
export function createThreadVoiceController(deps: ThreadVoiceDependencies) {
  let state: ThreadVoiceSessionState | null = null;
  let settings: ThreadVoiceSettings | null = null;
  let view = IDLE_VIEW;
  let releases: Array<() => void> = [];
  // Bumped by every open and end, so an open still awaiting the network knows it was superseded.
  let generation = 0;
  const listeners = new Set<() => void>();

  const ownerKey = () => (state === null ? null : threadVoiceOwnerKey(state.parent));
  const voice = () => {
    const snapshot = deps.voiceInput.getSnapshot();
    return snapshot.ownerKey !== null && snapshot.ownerKey === ownerKey() ? snapshot.state : null;
  };
  const userBusy = () => {
    const phase = voice()?.phase;
    return phase !== undefined && USER_BUSY_PHASES.has(phase);
  };
  const readAloudStatus = () => {
    const snapshot = deps.readAloud.getSnapshot();
    const prefix = state === null ? null : `${threadVoiceOwnerKey(state.parent)}:`;
    return prefix !== null && snapshot.id?.startsWith(prefix) ? snapshot.status : null;
  };
  const sideChatRef = (session: ThreadVoiceSessionState): ThreadVoiceParent | null => {
    const threadId = sideChatOf(session);
    return threadId === null ? null : { environmentId: session.parent.environmentId, threadId };
  };

  const computeView = (): ThreadVoiceView => {
    if (state === null) return IDLE_VIEW;
    const voiceState = voice();
    const sideChat = sideChatRef(state);
    const parent = deps.threads.readParent(state.parent);
    return {
      session: state,
      status: resolveThreadVoiceEffectiveStatus({
        link: state.link.status,
        voicePhase: voiceState?.phase ?? null,
        readAloud: readAloudStatus(),
        queued: state.pendingOutboxMessageId !== null,
        companionWorking:
          sideChat !== null && (deps.threads.readCompanion(sideChat)?.working ?? false),
        hasReply: state.lastCompanionText !== null,
      }),
      parentTitle: parent?.title ?? null,
      parentStatus: parent?.status ?? null,
      error: state.link.status === "error" ? state.link.error : (voiceState?.error ?? null),
      microphoneBlocked: voiceState?.errorAction === "settings",
    };
  };
  const refresh = () => {
    const next = computeView();
    if (sameView(view, next)) return;
    view = next;
    for (const listener of listeners) listener();
  };
  const dispatch = (action: ThreadVoiceAction) => {
    state = threadVoiceReducer(state, action);
    refresh();
  };

  const persist = (session: ThreadVoiceSessionState) => {
    const sideChatThreadId = sideChatOf(session);
    if (sideChatThreadId === null) return Promise.resolve();
    return deps.storage.write(
      scopedThreadKey(session.parent.environmentId, session.parent.threadId),
      { sideChatThreadId, briefedParentKey: session.lastBriefedParentKey },
    );
  };

  const queue = async (text: string) => {
    const session = state;
    const sideChat = session && sideChatRef(session);
    if (!sideChat || !settings) return;
    try {
      const messageId = await deps.threads.send(sideChat, text, settings);
      if (state?.parent === session.parent) dispatch({ type: "queued", messageId });
    } catch (error) {
      if (state?.parent === session.parent) {
        dispatch({ type: "failed", error: deps.describeError(error) });
      }
    }
  };

  const brief = (text: string, key: string | null) => {
    dispatch({ type: "briefed", key });
    if (state) void persist(state);
    return queue(text);
  };

  const sendParentUpdate = (update: ParentVoiceUpdate, snapshot: ParentVoiceSnapshot | null) =>
    brief(buildVoiceParentUpdatePrompt({ update, snapshot }), update.key);

  const speak = async (session: ThreadVoiceSessionState, messageId: string, text: string) => {
    const id = threadVoiceReadId(session.parent, messageId);
    const voiceSettings = resolveThreadVoiceReadAloudSettings(deps.readAloudSettings());
    await deps.readAloud.start(id, text, voiceSettings);
    const after = deps.readAloud.getSnapshot();
    // A server voice that fails, such as after losing signal, falls back to the phone's own once.
    if (after.id === id && after.status === "error" && voiceSettings.provider !== "system") {
      await deps.readAloud.start(id, text, { ...voiceSettings, provider: "system" });
    }
  };

  const speakLatestReply = () => {
    const session = state;
    if (session === null || userBusy()) return;
    const { lastCompanionMessageId: id, lastCompanionText: text } = session;
    if (id === null || text === null || id === session.lastSpokenMessageId) return;
    dispatch({ type: "spoken", messageId: id });
    void speak(session, id, text).catch(() => {});
  };

  /** Reacts to any change in the threads, the outbox, or the voice input. Safe to repeat. */
  const sync = () => {
    const session = state;
    const sideChat = session && sideChatRef(session);
    if (!session || !sideChat) return refresh();
    if (
      session.pendingOutboxMessageId !== null &&
      !deps.threads.isQueued(session.pendingOutboxMessageId)
    ) {
      dispatch({ type: "delivered" });
    }
    const companion = deps.threads.readCompanion(sideChat);
    if (companion?.latestReply && !companion.working) {
      dispatch({ type: "companion-replied", reply: companion.latestReply });
    }
    const parent = deps.threads.readParent(session.parent);
    const update =
      parent && state ? detectParentVoiceUpdate(state.lastBriefedParentKey, parent) : null;
    if (update && userBusy()) dispatch({ type: "briefing-deferred", update });
    else if (update) void sendParentUpdate(update, parent);
    else if (state?.pendingBriefing && !userBusy())
      void sendParentUpdate(state.pendingBriefing, parent);
    speakLatestReply();
    refresh();
  };

  const target = (session: ThreadVoiceSessionState): VoiceInputTarget => {
    const key = threadVoiceOwnerKey(session.parent);
    return {
      ownerKey: key,
      label: deps.threads.readParent(session.parent)?.title,
      readDraft: () => ({ ownerKey: key, text: "", selection: { start: 0, end: 0 } }),
      commitDraft: (text) => {
        const transcript = text.trim();
        if (transcript.length === 0 || state?.parent !== session.parent) return;
        dispatch({ type: "user-spoke", transcript });
        void queue(
          buildVoiceFollowUpPrompt({
            transcript,
            snapshot: deps.threads.readParent(session.parent),
          }),
        );
      },
    };
  };

  const startRecording = () => {
    if (state === null) return;
    if (readAloudStatus() !== null) deps.readAloud.stop();
    void deps.voiceInput.start(target(state));
  };

  const end = () => {
    if (state === null) return;
    generation++;
    const key = ownerKey();
    if (key !== null && voice() !== null) deps.voiceInput.cancel(key);
    if (readAloudStatus() !== null) deps.readAloud.stop();
    for (const release of releases) release();
    releases = [];
    state = null;
    settings = null;
    refresh();
  };

  const open = async (parent: ThreadVoiceParent, nextSettings: ThreadVoiceSettings) => {
    if (state !== null && sameParent(state.parent, parent)) {
      settings = nextSettings;
      return;
    }
    end();
    const run = ++generation;
    settings = nextSettings;
    dispatch({ type: "opened", parent });
    releases.push(
      deps.threads.watch(parent, sync),
      deps.threads.watchOutbox(sync),
      deps.voiceInput.subscribe(sync),
      deps.readAloud.subscribe(refresh),
    );
    try {
      const record = await deps.storage.read(
        scopedThreadKey(parent.environmentId, parent.threadId),
      );
      if (run !== generation) return;
      const reused =
        record !== null &&
        (await deps.threads.sideChatExists({
          environmentId: parent.environmentId,
          threadId: record.sideChatThreadId,
        }))
          ? record
          : null;
      if (run !== generation) return;
      const sideChatThreadId =
        reused?.sideChatThreadId ?? (await deps.threads.forkSideChat(parent));
      if (run !== generation) return;
      const sideChat = { environmentId: parent.environmentId, threadId: sideChatThreadId };
      releases.push(deps.threads.watch(sideChat, sync));
      const snapshot = deps.threads.readParent(parent);
      const currentKey =
        snapshot === null ? null : (currentParentVoiceUpdate(snapshot)?.key ?? null);
      const companionReply = deps.threads.readCompanion(sideChat)?.latestReply ?? null;
      const replyIsCurrent =
        reused !== null && companionReply !== null && reused.briefedParentKey === currentKey;
      dispatch({ type: "bound", sideChatThreadId, companionReply, replyIsCurrent });
      if (replyIsCurrent) dispatch({ type: "briefed", key: currentKey });
      else
        await brief(
          buildVoiceBriefingPrompt({ parentThreadId: parent.threadId, snapshot }),
          currentKey,
        );
      if (run === generation) sync();
    } catch (error) {
      if (run === generation) dispatch({ type: "failed", error: deps.describeError(error) });
    }
  };

  const reset = async () => {
    if (state === null || settings === null) return;
    const { parent } = state;
    const current = settings;
    end();
    await deps.storage.write(scopedThreadKey(parent.environmentId, parent.threadId), null);
    await open(parent, current);
  };

  return {
    getSnapshot: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open,
    end,
    reset,
    /** The one big button: talk, stop talking, or cut the reply short and talk. */
    tap() {
      if (state === null) return;
      if (state.link.status === "error" && state.link.sideChatThreadId === null) {
        const { parent } = state;
        const current = settings;
        end();
        if (current !== null) void open(parent, current);
        return;
      }
      const action = resolveThreadVoiceTapAction(view.status);
      if (action === "stop-recording") deps.voiceInput.stop();
      else if (action === "start-recording" || action === "interrupt-and-record") startRecording();
    },
    cancelRecording() {
      const key = ownerKey();
      if (key !== null) deps.voiceInput.cancel(key);
    },
    pause() {
      const status = readAloudStatus();
      if (status === "playing" || status === "loading") deps.readAloud.pause();
    },
    resume() {
      if (readAloudStatus() === "paused") void deps.readAloud.resume();
    },
    replay() {
      const session = state;
      if (
        session === null ||
        session.lastCompanionMessageId === null ||
        session.lastCompanionText === null
      )
        return;
      if (readAloudStatus() !== null) deps.readAloud.stop();
      void speak(session, session.lastCompanionMessageId, session.lastCompanionText).catch(
        () => {},
      );
    },
  };
}

export type ThreadVoiceController = ReturnType<typeof createThreadVoiceController>;
