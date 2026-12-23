import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import type { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";

import { scopedThreadKey } from "../../lib/scopedEntities";
import type { VoiceInputTarget } from "../voice-input/voiceInputSession";
import {
  briefingCursorOf,
  detectParentVoiceUpdate,
  EMPTY_BRIEFED_CURSOR,
  resolveThreadVoiceEffectiveStatus,
  resolveThreadVoiceReadAloudSettings,
  resolveThreadVoiceTapAction,
  sameBriefedCursor,
  sideChatOf,
  threadVoiceReducer,
  type CompanionVoiceSnapshot,
  type CompanionVoiceStatus,
  type ParentBriefedCursor,
  type ParentVoiceSnapshot,
  type ParentVoiceStatus,
  type ThreadVoiceAction,
  type ThreadVoiceEffectiveStatus,
  type ThreadVoiceOutgoing,
  type ThreadVoiceParent,
  type ThreadVoiceSessionState,
  type VoiceDelivery,
} from "./threadVoiceModel";
import {
  buildVoiceBriefingPrompt,
  buildVoiceFollowUpPrompt,
  buildVoiceParentUpdatePrompt,
} from "./threadVoicePrompts";
import type { ThreadVoiceStorage } from "./threadVoiceStorage";

/** The parent's permissions, with the model its companion answers on. */
export type ThreadVoiceSettings = {
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection: ModelSelection;
  /** The environment starts digest-only companion side chats instead of native forks. */
  readonly voiceCompanion?: boolean;
};

/** A short fixed line spoken once when Voice Mode needs the user, so they need not look. */
export type ThreadVoiceCue = "microphone-blocked" | "companion-needs-you" | "snag";

/** Milestones of a Voice Mode run, for haptics and timing. */
export type ThreadVoiceEvent =
  | { readonly type: "open" | "linked" | "reply" | "speaking" | "error" }
  | { readonly type: "sent"; readonly kind: "user" | "briefing" };

export type ThreadVoiceDependencies = {
  readonly storage: ThreadVoiceStorage;
  readonly threads: {
    readonly readParent: (ref: ThreadVoiceParent) => ParentVoiceSnapshot | null;
    readonly readCompanion: (ref: ThreadVoiceParent) => CompanionVoiceSnapshot | null;
    /**
     * Resolves true once the side chat and its messages have loaded, and false only when its
     * environment confirms it is gone. Rejects when it cannot tell yet, such as without signal.
     */
    readonly sideChatExists: (
      ref: ThreadVoiceParent,
      options?: { readonly voiceCompanion?: boolean },
    ) => Promise<boolean>;
    /** Keeps the thread loaded and calls `onChange` when it changes; returns the release. */
    readonly watch: (ref: ThreadVoiceParent, onChange: () => void) => () => void;
    /** Rejects with a displayable error when the side chat could not start. */
    readonly forkSideChat: (
      parent: ThreadVoiceParent,
      options: { readonly voiceCompanion: boolean },
    ) => Promise<ThreadId>;
    /** Queues `text` in the durable outbox, which retries it until the server takes or refuses it. */
    readonly send: (
      ref: ThreadVoiceParent,
      text: string,
      settings: ThreadVoiceSettings,
    ) => Promise<MessageId>;
    readonly delivery: (ref: ThreadVoiceParent, messageId: MessageId) => VoiceDelivery;
    /** Dismisses the outbox's record of a refused message once Voice Mode has shown it. */
    readonly clearRejection: (ref: ThreadVoiceParent, messageId: MessageId) => void;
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
  /** Loads the reply voice ahead of the first reply; may throw. */
  readonly warmReadAloud: (settings: ReadAloudSettings) => void;
  readonly cueText: (cue: ThreadVoiceCue) => string;
  readonly onEvent: (event: ThreadVoiceEvent) => void;
  readonly describeError: (error: unknown) => string;
};

export type ThreadVoiceView = {
  readonly session: ThreadVoiceSessionState | null;
  readonly status: ThreadVoiceEffectiveStatus;
  readonly parentTitle: string | null;
  readonly parentStatus: ParentVoiceStatus | null;
  readonly companionStatus: CompanionVoiceStatus | null;
  readonly sideChatRef: ThreadVoiceParent | null;
  readonly error: string | null;
  /** Recording failed because the microphone is blocked; the fix is in system settings. */
  readonly microphoneBlocked: boolean;
  /** Another screen is dictating, so Voice Mode can neither listen nor speak until it finishes. */
  readonly micBusyElsewhere: boolean;
};

const IDLE_VIEW: ThreadVoiceView = {
  session: null,
  status: "idle",
  parentTitle: null,
  parentStatus: null,
  companionStatus: null,
  sideChatRef: null,
  error: null,
  microphoneBlocked: false,
  micBusyElsewhere: false,
};

const sameView = (left: ThreadVoiceView, right: ThreadVoiceView) =>
  left.session === right.session &&
  left.status === right.status &&
  left.parentTitle === right.parentTitle &&
  left.parentStatus === right.parentStatus &&
  left.companionStatus === right.companionStatus &&
  left.sideChatRef?.threadId === right.sideChatRef?.threadId &&
  left.error === right.error &&
  left.microphoneBlocked === right.microphoneBlocked &&
  left.micBusyElsewhere === right.micBusyElsewhere;

const sameParent = (left: ThreadVoiceParent, right: ThreadVoiceParent) =>
  left.environmentId === right.environmentId && left.threadId === right.threadId;

export const threadVoiceOwnerKey = (parent: ThreadVoiceParent) =>
  `thread-voice:${parent.environmentId}:${parent.threadId}`;

/** Read Aloud ids for Voice Mode replies; the thread's own Read Aloud bar ignores this prefix. */
export const threadVoiceReadId = (parent: ThreadVoiceParent, messageId: string) =>
  `${threadVoiceOwnerKey(parent)}:${messageId}`;

const cueReadPrefix = (parent: ThreadVoiceParent) => `${threadVoiceOwnerKey(parent)}:cue:`;

/**
 * What Voice Mode needs from the user right now, if anything. A reply the voice could not speak
 * is left out: its cue would go through the same voice that just failed.
 */
export function resolveThreadVoiceCue(view: ThreadVoiceView): ThreadVoiceCue | null {
  if (view.microphoneBlocked) return "microphone-blocked";
  if (
    (view.companionStatus === "needs-input" || view.companionStatus === "error") &&
    (view.status === "ready" || view.status === "idle")
  ) {
    return "companion-needs-you";
  }
  return view.status === "error" ? "snag" : null;
}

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
  // Bumped by every open, end and reset, so async work started earlier knows it was superseded.
  let generation = 0;
  // Bumped by every speak, recording, replay and end. Read Aloud publishes a reading only after
  // preparing its words, so a speech in flight is tracked here until `start` settles.
  let speechRun = 0;
  let speechInFlight = false;
  let speechError: string | null = null;
  let userPaused = false;
  // The cue last spoken for the current trouble, so it is said once rather than on every change.
  let announcedCue: ThreadVoiceCue | null = null;
  let cueCount = 0;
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
  /** Anyone, Voice Mode included, is using the one microphone. */
  const micHeld = () => USER_BUSY_PHASES.has(deps.voiceInput.getSnapshot().state.phase);
  const micBusyElsewhere = () => micHeld() && !userBusy();
  /** Read Aloud's reading when it is Voice Mode's, a cue included. */
  const ownReading = () => {
    const snapshot = deps.readAloud.getSnapshot();
    const prefix = state === null ? null : `${threadVoiceOwnerKey(state.parent)}:`;
    return prefix !== null && snapshot.id?.startsWith(prefix) ? snapshot : null;
  };
  const cueReading = () => {
    const reading = ownReading();
    return reading !== null && state !== null && reading.id?.startsWith(cueReadPrefix(state.parent))
      ? reading
      : null;
  };
  /** The status of a Voice Mode reply being read; cues never change what the sheet shows. */
  const readAloudStatus = () => {
    const reading = ownReading();
    return reading === null || state === null || reading.id?.startsWith(cueReadPrefix(state.parent))
      ? null
      : reading.status;
  };
  const sideChatRef = (session: ThreadVoiceSessionState): ThreadVoiceParent | null => {
    const threadId = sideChatOf(session);
    return threadId === null ? null : { environmentId: session.parent.environmentId, threadId };
  };
  const pendingDelivery = (
    session: ThreadVoiceSessionState,
    sideChat: ThreadVoiceParent | null,
  ) => {
    let delivery: "idle" | "sending" | "offline" = "idle";
    if (sideChat === null) return delivery;
    for (const outgoing of session.outgoing) {
      if (outgoing.delivered) continue;
      const status = deps.threads.delivery(sideChat, outgoing.messageId).status;
      if (status === "offline") return "offline";
      if (status === "sending") delivery = "sending";
    }
    return delivery;
  };

  const computeView = (): ThreadVoiceView => {
    if (state === null) return IDLE_VIEW;
    const voiceState = voice();
    const sideChat = sideChatRef(state);
    const parent = deps.threads.readParent(state.parent);
    const companion = sideChat === null ? null : deps.threads.readCompanion(sideChat);
    const reading = readAloudStatus();
    return {
      session: state,
      status: resolveThreadVoiceEffectiveStatus({
        link: state.link.status,
        voicePhase: voiceState?.phase ?? null,
        readAloud: reading,
        delivery: pendingDelivery(state, sideChat),
        awaitingReply: state.awaitingReply !== null,
        companionWorking: companion?.status === "working",
        hasReply: state.lastCompanionText !== null,
      }),
      parentTitle: parent?.title ?? null,
      parentStatus: parent?.status ?? null,
      companionStatus: companion?.status ?? null,
      sideChatRef: sideChat,
      error:
        state.link.status === "error"
          ? state.link.error
          : (voiceState?.error ?? (reading === "error" ? speechError : null)),
      microphoneBlocked: voiceState?.errorAction === "settings",
      micBusyElsewhere: micBusyElsewhere(),
    };
  };
  const speechActive = () => {
    const status = readAloudStatus();
    return speechInFlight || (status !== null && status !== "error");
  };
  const replyUnspoken = () =>
    state !== null &&
    state.lastCompanionMessageId !== null &&
    state.lastCompanionMessageId !== state.lastSpokenMessageId;
  /** Speaks a new cue once, after any reply and while nobody holds the microphone. */
  const announceCue = (next: ThreadVoiceView) => {
    const cue = resolveThreadVoiceCue(next);
    if (cue === announcedCue) return;
    if (cue !== null && (micHeld() || speechActive() || replyUnspoken())) return;
    announcedCue = cue;
    if (cue === null || state === null) return;
    const id = `${cueReadPrefix(state.parent)}${++cueCount}`;
    const voiceSettings = resolveThreadVoiceReadAloudSettings(deps.readAloudSettings());
    void deps.readAloud
      .start(id, deps.cueText(cue), { ...voiceSettings, provider: "system" })
      .catch(() => {});
  };
  const stopCue = () => {
    const reading = ownReading();
    if (state !== null && reading?.id?.startsWith(cueReadPrefix(state.parent))) {
      deps.readAloud.stop();
    }
  };
  const refresh = () => {
    const next = computeView();
    announceCue(next);
    if (sameView(view, next)) return;
    const previous = view;
    view = next;
    if (next.status === "speaking" && previous.status !== "speaking") {
      deps.onEvent({ type: "speaking" });
    }
    if (next.error !== null && next.error !== previous.error) deps.onEvent({ type: "error" });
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
      { sideChatThreadId, briefed: session.acknowledged },
    );
  };

  type Outgoing =
    | { readonly kind: "user"; readonly transcript: string }
    | { readonly kind: "briefing"; readonly cursor: ParentBriefedCursor };

  const queue = async (text: string, outgoing: Outgoing) => {
    const run = generation;
    const session = state;
    const sideChat = session && sideChatRef(session);
    if (!sideChat || !settings) return;
    if (outgoing.kind === "briefing")
      dispatch({ type: "briefing-claimed", cursor: outgoing.cursor });
    try {
      const messageId = await deps.threads.send(sideChat, text, settings);
      if (run !== generation) return;
      const sent: ThreadVoiceOutgoing =
        outgoing.kind === "user"
          ? { messageId, delivered: false, kind: "user", transcript: outgoing.transcript }
          : { messageId, delivered: false, kind: "briefing", cursor: outgoing.cursor };
      dispatch({ type: "sent", outgoing: sent });
      deps.onEvent({ type: "sent", kind: outgoing.kind });
    } catch (error) {
      if (run !== generation) return;
      dispatch({
        type: "send-failed",
        error: deps.describeError(error),
        transcript: outgoing.kind === "user" ? outgoing.transcript : null,
      });
    }
  };

  const sendUserTranscript = (session: ThreadVoiceSessionState, transcript: string) =>
    queue(
      buildVoiceFollowUpPrompt({ transcript, snapshot: deps.threads.readParent(session.parent) }),
      { kind: "user", transcript },
    );

  /** Cancels Voice Mode's speech, including one still preparing its words. */
  const stopSpeech = () => {
    const reading = speechInFlight || ownReading() !== null;
    speechRun++;
    speechInFlight = false;
    speechError = null;
    userPaused = false;
    if (reading) deps.readAloud.stop();
  };

  const speak = async (session: ThreadVoiceSessionState, messageId: string, text: string) => {
    const run = generation;
    const speech = ++speechRun;
    speechInFlight = true;
    speechError = null;
    userPaused = false;
    const current = () => run === generation && speech === speechRun && !micHeld();
    const id = threadVoiceReadId(session.parent, messageId);
    const voiceSettings = resolveThreadVoiceReadAloudSettings(deps.readAloudSettings());
    try {
      await deps.readAloud.start(id, text, voiceSettings);
      let after = deps.readAloud.getSnapshot();
      // A server voice that fails, such as after losing signal, falls back to the phone's own once.
      if (
        current() &&
        after.id === id &&
        after.status === "error" &&
        voiceSettings.provider !== "system"
      ) {
        await deps.readAloud.start(id, text, { ...voiceSettings, provider: "system" });
        after = deps.readAloud.getSnapshot();
      }
      if (current() && after.id === id && after.status === "error") {
        speechError = after.error ?? null;
      } else if (
        run === generation &&
        speech === speechRun &&
        micHeld() &&
        after.id === id &&
        (after.status === "error" || after.status === "paused")
      ) {
        // Another composer took the microphone during preparation or activation; defer speech until it finishes.
        if (after.status === "paused") deps.readAloud.stop();
        dispatch({ type: "unspoken", messageId });
      }
    } finally {
      if (speech === speechRun) {
        speechInFlight = false;
        refresh();
      }
    }
  };

  const speakLatestReply = () => {
    const session = state;
    // Held, not dropped: the reply is spoken once the microphone is free again.
    if (session === null || micHeld()) return;
    const { lastCompanionMessageId: id, lastCompanionText: text } = session;
    if (id === null || text === null || id === session.lastSpokenMessageId) return;
    dispatch({ type: "spoken", messageId: id });
    void speak(session, id, text).catch(() => {});
  };

  const settleOutgoing = (session: ThreadVoiceSessionState, sideChat: ThreadVoiceParent) => {
    for (const outgoing of session.outgoing) {
      const delivery = deps.threads.delivery(sideChat, outgoing.messageId);
      if (delivery.status === "rejected") {
        dispatch({ type: "rejected", messageId: outgoing.messageId, error: delivery.error });
        deps.threads.clearRejection(sideChat, outgoing.messageId);
      } else if (delivery.status === "delivered" && !outgoing.delivered) {
        dispatch({ type: "delivered", messageId: outgoing.messageId });
      }
    }
  };

  /** Reacts to any change in the threads, the outbox, or the voice input. Safe to repeat. */
  const sync = () => {
    const session = state;
    const sideChat = session && sideChatRef(session);
    if (!session || !sideChat) return refresh();
    if (
      micBusyElsewhere() &&
      !userPaused &&
      readAloudStatus() === "paused" &&
      session.lastSpokenMessageId !== null
    ) {
      const deferredMessageId = session.lastSpokenMessageId;
      stopSpeech();
      dispatch({ type: "unspoken", messageId: deferredMessageId });
    }
    // Cues have no Pause control, so a paused cue means another audio user took focus. Clear it
    // instead of leaving Read Aloud paused, and allow re-announcement once the mic is free.
    if (cueReading()?.status === "paused") {
      stopCue();
      announcedCue = null;
    }
    settleOutgoing(session, sideChat);
    const companion = deps.threads.readCompanion(sideChat);
    if (companion) {
      const prevAck = state?.acknowledged ?? EMPTY_BRIEFED_CURSOR;
      const prevReply = state?.lastCompanionMessageId ?? null;
      dispatch({ type: "companion-observed", companion });
      if (state && !sameBriefedCursor(prevAck, state.acknowledged)) void persist(state);
      if (state && state.lastCompanionMessageId !== prevReply) deps.onEvent({ type: "reply" });
    }
    const parent = deps.threads.readParent(session.parent);
    // Held while the user talks, then checked against the parent as it is by then, so a question
    // answered meanwhile is never announced. Paused while a send has failed, until a retry.
    const update =
      parent && state?.link.status === "ready" && !userBusy()
        ? detectParentVoiceUpdate(state.briefed, parent)
        : null;
    if (update) {
      void queue(buildVoiceParentUpdatePrompt({ update, snapshot: parent }), {
        kind: "briefing",
        cursor: update.cursor,
      });
    }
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
        void sendUserTranscript(session, transcript);
      },
    };
  };

  const startRecording = () => {
    if (state === null || micBusyElsewhere()) return;
    stopSpeech();
    void deps.voiceInput.start(target(state));
  };

  const end = () => {
    generation++;
    if (state === null) return;
    const key = ownerKey();
    const ownsMic = voice() !== null;
    const reading = speechInFlight || ownReading() !== null;
    announcedCue = null;
    speechRun++;
    speechInFlight = false;
    speechError = null;
    // Detached first, so the cancels below cannot reach a sync that would send a held briefing.
    for (const release of releases) release();
    releases = [];
    state = null;
    settings = null;
    if (key !== null && ownsMic) deps.voiceInput.cancel(key);
    if (reading) deps.readAloud.stop();
    refresh();
  };

  const open = async (parent: ThreadVoiceParent, nextSettings: ThreadVoiceSettings) => {
    if (state !== null && sameParent(state.parent, parent)) {
      settings = nextSettings;
      return;
    }
    end();
    const run = ++generation;
    const parentKey = scopedThreadKey(parent.environmentId, parent.threadId);
    settings = nextSettings;
    deps.onEvent({ type: "open" });
    // Loads the voice while the side chat forks and the model thinks.
    try {
      deps.warmReadAloud(resolveThreadVoiceReadAloudSettings(deps.readAloudSettings()));
    } catch {}
    dispatch({ type: "opened", parent });
    releases.push(
      deps.threads.watch(parent, sync),
      deps.threads.watchOutbox(sync),
      deps.voiceInput.subscribe(sync),
      deps.readAloud.subscribe(sync),
    );
    try {
      const record = await deps.storage.read(parentKey);
      if (run !== generation) return;
      // A lookup that cannot tell rejects, keeping the mapping so a retry finds the same chat.
      const reused =
        record !== null &&
        (await deps.threads.sideChatExists(
          {
            environmentId: parent.environmentId,
            threadId: record.sideChatThreadId,
          },
          { voiceCompanion: nextSettings.voiceCompanion === true },
        ))
          ? record
          : null;
      if (run !== generation) return;
      const sideChatThreadId =
        reused?.sideChatThreadId ??
        (await deps.threads.forkSideChat(parent, {
          voiceCompanion: nextSettings.voiceCompanion === true,
        }));
      if (run !== generation) return;
      const sideChat = { environmentId: parent.environmentId, threadId: sideChatThreadId };
      const snapshot = deps.threads.readParent(parent);
      const companion = deps.threads.readCompanion(sideChat);
      const companionReply = companion?.latestReply ?? null;
      const acknowledged = reused?.briefed ?? EMPTY_BRIEFED_CURSOR;
      const replyIsCurrent =
        reused !== null &&
        companionReply !== null &&
        snapshot !== null &&
        detectParentVoiceUpdate(acknowledged, snapshot) === null;
      dispatch({
        type: "bound",
        sideChatThreadId,
        companionReply,
        companionRunId: companion?.latestRunId ?? null,
        replyIsCurrent,
        acknowledged,
      });
      deps.onEvent({ type: "linked" });
      if (reused === null && state) void persist(state);
      // Bound before watching, so the side chat's existing reply is never taken for a new one.
      releases.push(deps.threads.watch(sideChat, sync));
      if (!replyIsCurrent) await sendBriefing(parent);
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
    const run = ++generation;
    await deps.storage.write(scopedThreadKey(parent.environmentId, parent.threadId), null);
    if (run === generation) await open(parent, current);
  };

  const sendBriefing = (parent: ThreadVoiceParent) => {
    const snapshot = deps.threads.readParent(parent);
    return queue(buildVoiceBriefingPrompt({ parentThreadId: parent.threadId, snapshot }), {
      kind: "briefing",
      cursor: briefingCursorOf(snapshot),
    });
  };

  /** Clears a failed send, sends what the user said again, and resumes held briefings. */
  const retry = (session: ThreadVoiceSessionState) => {
    dispatch({ type: "retried" });
    if (session.failedUserTranscript !== null) {
      void sendUserTranscript(session, session.failedUserTranscript);
    }
    // A chat that never received its opening briefing needs the full one, with its voice rules.
    const introduced =
      session.lastCompanionMessageId !== null ||
      session.acknowledged.replyId !== null ||
      session.acknowledged.requestId !== null;
    if (!introduced) void sendBriefing(session.parent);
    sync();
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
    /** The one big button: talk, stop talking, cut the reply short and talk, or retry. */
    tap() {
      if (state === null || micBusyElsewhere()) return;
      stopCue();
      if (state.link.status === "error") {
        if (state.link.sideChatThreadId !== null) return retry(state);
        const { parent } = state;
        const current = settings;
        end();
        return current === null ? undefined : open(parent, current);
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
      if (status === "playing" || status === "loading") {
        userPaused = true;
        deps.readAloud.pause();
      }
    },
    resume() {
      if (readAloudStatus() === "paused") {
        userPaused = false;
        void deps.readAloud.resume();
      }
    },
    replay() {
      const session = state;
      if (
        session === null ||
        session.lastCompanionMessageId === null ||
        session.lastCompanionText === null ||
        micHeld()
      )
        return;
      stopSpeech();
      void speak(session, session.lastCompanionMessageId, session.lastCompanionText).catch(
        () => {},
      );
    },
  };
}

export type ThreadVoiceController = ReturnType<typeof createThreadVoiceController>;
