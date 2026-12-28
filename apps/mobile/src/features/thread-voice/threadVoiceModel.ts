import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { VoiceInputPhase } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";

export type ThreadVoiceParent = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
};

export type ParentVoiceStatus = "running" | "needs-input" | "idle" | "error";

export type VoiceReply = { readonly id: string; readonly text: string };

export type ParentVoicePending =
  | {
      readonly kind: "question";
      readonly requestId: string;
      readonly questions: ReadonlyArray<{
        readonly question: string;
        readonly options: ReadonlyArray<string>;
      }>;
    }
  | { readonly kind: "approval"; readonly requestId: string; readonly summary: string };

export type ParentVoiceSnapshot = {
  readonly title: string;
  readonly status: ParentVoiceStatus;
  readonly latestReply: VoiceReply | null;
  readonly pending: ParentVoicePending | null;
};

/** The parent reply and request the side chat last heard about, tracked apart so neither repeats. */
export type ParentBriefedCursor = {
  readonly replyId: string | null;
  readonly requestId: string | null;
};

export const EMPTY_BRIEFED_CURSOR: ParentBriefedCursor = { replyId: null, requestId: null };

export type ParentVoiceUpdate =
  | { readonly kind: "reply"; readonly cursor: ParentBriefedCursor; readonly reply: VoiceReply }
  | {
      readonly kind: "pending";
      readonly cursor: ParentBriefedCursor;
      readonly pending: ParentVoicePending;
    };

/** "needs-input" covers approvals, questions and subagent requests the user answers in the chat. */
export type CompanionVoiceStatus = "working" | "needs-input" | "error" | "idle";

/** The companion side chat as Voice Mode reads it: what it is doing, and its last answer. */
export type CompanionVoiceSnapshot = {
  readonly status: CompanionVoiceStatus;
  readonly latestReply: VoiceReply | null;
  readonly latestRunId?: string | null;
};

/** Where a Voice Mode message stands in the outbox. "offline" is waiting out a retry or signal. */
export type VoiceDelivery =
  | { readonly status: "sending" | "offline" | "delivered" }
  | { readonly status: "rejected"; readonly error: string };

type VoiceShell = Pick<
  EnvironmentThreadShell,
  | "title"
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "interactionMode"
  | "latestRun"
  | "runtime"
  | "remoteWorking"
>;
type VoiceMessage = Pick<OrchestrationV2ConversationMessage, "id" | "role" | "text" | "streaming">;

export function latestCompletedReply(messages: ReadonlyArray<VoiceMessage>): VoiceReply | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "assistant" && !message.streaming && message.text.trim().length > 0) {
      return { id: message.id, text: message.text };
    }
  }
  return null;
}

function pendingOf(requests: PendingThreadRequests | null): ParentVoicePending | null {
  const input = requests?.userInputs[0];
  if (input) {
    return {
      kind: "question",
      requestId: input.requestId,
      questions: input.questions.map((question) => ({
        question: question.question,
        options: question.options.map((option) => option.label),
      })),
    };
  }
  const approval = requests?.approvals[0];
  if (approval) {
    return {
      kind: "approval",
      requestId: approval.requestId,
      summary: approval.detail ?? approval.reason ?? approval.requestKind,
    };
  }
  return null;
}

export function extractParentVoiceSnapshot(input: {
  readonly shell: VoiceShell;
  readonly messages: ReadonlyArray<VoiceMessage>;
  readonly pendingRequests: PendingThreadRequests | null;
}): ParentVoiceSnapshot {
  const { shell } = input;
  const pending = pendingOf(input.pendingRequests);
  const status: ParentVoiceStatus =
    pending !== null || shell.hasPendingApprovals || shell.hasPendingUserInput
      ? "needs-input"
      : isThreadWorking(shell)
        ? "running"
        : shell.latestRun?.status === "failed"
          ? "error"
          : "idle";
  return {
    title: shell.title,
    status,
    latestReply: latestCompletedReply(input.messages),
    pending,
  };
}

export function extractCompanionVoiceSnapshot(input: {
  readonly shell: VoiceShell;
  readonly messages: ReadonlyArray<VoiceMessage>;
}): CompanionVoiceSnapshot {
  const { shell } = input;
  const status: CompanionVoiceStatus =
    shell.hasPendingApprovals || shell.hasPendingUserInput || shell.pendingSubagentRequest !== null
      ? "needs-input"
      : isThreadWorking(shell)
        ? "working"
        : shell.latestRun?.status === "failed"
          ? "error"
          : "idle";
  return {
    status,
    latestReply: latestCompletedReply(input.messages),
    latestRunId: shell.latestRun?.runId ?? null,
  };
}

export function sameBriefedCursor(left: ParentBriefedCursor, right: ParentBriefedCursor): boolean {
  return left.replyId === right.replyId && left.requestId === right.requestId;
}

function mergeBriefedCursor(
  base: ParentBriefedCursor,
  next: ParentBriefedCursor,
): ParentBriefedCursor {
  return {
    replyId: next.replyId ?? base.replyId,
    requestId: next.requestId ?? base.requestId,
  };
}

function recomputeBriefed(
  acknowledged: ParentBriefedCursor,
  outgoing: ReadonlyArray<ThreadVoiceOutgoing>,
): ParentBriefedCursor {
  let cursor = acknowledged;
  for (const item of outgoing) {
    if (item.kind === "briefing") cursor = mergeBriefedCursor(cursor, item.cursor);
  }
  return cursor;
}

/** What a full briefing of `snapshot` covers, so later updates skip it. */
export function briefingCursorOf(snapshot: ParentVoiceSnapshot | null): ParentBriefedCursor {
  return {
    replyId: snapshot?.latestReply?.id ?? null,
    requestId: snapshot?.pending?.requestId ?? null,
  };
}

/**
 * What the companion should hear about next: a new question or approval first, then the reply of
 * a finished turn. Replies wait while the thread still runs, so mid-turn commentary is skipped.
 */
export function detectParentVoiceUpdate(
  briefed: ParentBriefedCursor,
  snapshot: ParentVoiceSnapshot,
): ParentVoiceUpdate | null {
  const { pending, latestReply } = snapshot;
  if (pending && pending.requestId !== briefed.requestId) {
    return { kind: "pending", cursor: { ...briefed, requestId: pending.requestId }, pending };
  }
  if (snapshot.status !== "running" && latestReply && latestReply.id !== briefed.replyId) {
    return { kind: "reply", cursor: { ...briefed, replyId: latestReply.id }, reply: latestReply };
  }
  return null;
}

/** Voice Mode always speaks and keeps speaking with the screen off; it keeps every other choice. */
export function resolveThreadVoiceReadAloudSettings(saved: ReadAloudSettings): ReadAloudSettings {
  return {
    ...saved,
    provider: saved.provider === "off" ? "system" : saved.provider,
    backgroundPlayback: true,
  };
}

export type ThreadVoiceEffectiveStatus =
  | "starting"
  | "idle"
  | "ready"
  | "listening"
  | "transcribing"
  | "queued"
  | "thinking"
  | "speaking"
  | "paused"
  | "error";

export type ThreadVoiceTapAction =
  | "start-recording"
  | "stop-recording"
  | "interrupt-and-record"
  | "none";

export function resolveThreadVoiceEffectiveStatus(input: {
  readonly link: ThreadVoiceLink["status"];
  /** The voice input's phase while Voice Mode owns it, otherwise null. */
  readonly voicePhase: VoiceInputPhase | null;
  /** Read Aloud's status while it reads a Voice Mode reply, otherwise null. */
  readonly readAloud: ReadAloudState["status"] | null;
  /** The least delivered Voice Mode message still in the outbox, or "idle" when none is. */
  readonly delivery: "idle" | "sending" | "offline";
  /** A sent message the companion has not answered yet. */
  readonly awaitingReply: boolean;
  readonly companionWorking: boolean;
  readonly hasReply: boolean;
}): ThreadVoiceEffectiveStatus {
  if (input.link === "error" || input.voicePhase === "error") return "error";
  if (input.link === "starting" || input.voicePhase === "preparing") return "starting";
  if (input.voicePhase === "recording") return "listening";
  if (input.voicePhase === "transcribing" || input.voicePhase === "post-processing")
    return "transcribing";
  if (input.readAloud === "loading" || input.readAloud === "playing") return "speaking";
  if (input.readAloud === "paused") return "paused";
  if (input.delivery === "offline") return "queued";
  if (input.delivery === "sending" || input.awaitingReply || input.companionWorking)
    return "thinking";
  return input.hasReply ? "ready" : "idle";
}

const TAP_ACTIONS: Record<ThreadVoiceEffectiveStatus, ThreadVoiceTapAction> = {
  listening: "stop-recording",
  speaking: "interrupt-and-record",
  paused: "start-recording",
  ready: "start-recording",
  idle: "start-recording",
  error: "start-recording",
  starting: "none",
  transcribing: "none",
  queued: "none",
  thinking: "none",
};

export function resolveThreadVoiceTapAction(
  status: ThreadVoiceEffectiveStatus,
): ThreadVoiceTapAction {
  return TAP_ACTIONS[status];
}

export type ThreadVoiceLink =
  | { readonly status: "starting" }
  | { readonly status: "ready"; readonly sideChatThreadId: ThreadId }
  | {
      readonly status: "error";
      readonly error: string;
      readonly sideChatThreadId: ThreadId | null;
    };

/** A message Voice Mode sent to the side chat, kept until its fate is known. */
export type ThreadVoiceOutgoing = {
  readonly messageId: MessageId;
  /** Left the outbox. Confirmed only once a later run or reply arrives, never while an old run is still active. */
  readonly delivered: boolean;
  readonly afterRunId?: string | null;
  readonly afterReplyId?: string | null;
} & (
  | { readonly kind: "user"; readonly transcript: string }
  | { readonly kind: "briefing"; readonly cursor: ParentBriefedCursor }
);

export type ThreadVoiceSessionState = {
  readonly parent: ThreadVoiceParent;
  readonly link: ThreadVoiceLink;
  /** What the side chat has been sent about the parent, delivered or not. */
  readonly briefed: ParentBriefedCursor;
  /** What the side chat has received about the parent; the part that is saved. */
  readonly acknowledged: ParentBriefedCursor;
  readonly outgoing: ReadonlyArray<ThreadVoiceOutgoing>;
  /** Set by a send; cleared by the companion's answer, its run ending, or a rejection. */
  readonly awaitingReply: {
    readonly afterReplyId: string | null;
    readonly afterRunId: string | null;
    readonly sawWork: boolean;
  } | null;
  /** What the user said in a message that could not be sent, so a retry sends it again. */
  readonly failedUserTranscript: string | null;
  readonly lastSpokenMessageId: string | null;
  readonly lastUserTranscript: string | null;
  readonly lastCompanionMessageId: string | null;
  readonly lastCompanionText: string | null;
  readonly lastCompanionRunId: string | null;
  readonly lastCompanionWorking: boolean;
};

export type ThreadVoiceAction =
  | { readonly type: "opened"; readonly parent: ThreadVoiceParent }
  | {
      readonly type: "bound";
      readonly sideChatThreadId: ThreadId;
      /** The side chat's last reply when it is reused; spoken only when it is still current. */
      readonly companionReply: VoiceReply | null;
      readonly companionRunId?: string | null;
      readonly replyIsCurrent: boolean;
      /** What the side chat had already received, from the saved mapping. */
      readonly acknowledged: ParentBriefedCursor;
    }
  | { readonly type: "failed"; readonly error: string }
  /** Claimed before the send, so a change that lands meanwhile does not brief twice. */
  | { readonly type: "briefing-claimed"; readonly cursor: ParentBriefedCursor }
  | { readonly type: "user-spoke"; readonly transcript: string }
  | { readonly type: "sent"; readonly outgoing: ThreadVoiceOutgoing }
  | { readonly type: "send-failed"; readonly error: string; readonly transcript: string | null }
  | { readonly type: "delivered"; readonly messageId: MessageId }
  | { readonly type: "rejected"; readonly messageId: MessageId; readonly error: string }
  | { readonly type: "retried" }
  | { readonly type: "companion-observed"; readonly companion: CompanionVoiceSnapshot }
  | { readonly type: "spoken"; readonly messageId: string }
  | { readonly type: "unspoken"; readonly messageId: string };

export function sideChatOf(state: ThreadVoiceSessionState | null): ThreadId | null {
  if (state === null || state.link.status === "starting") return null;
  return state.link.sideChatThreadId;
}

const linkError = (state: ThreadVoiceSessionState, error: string): ThreadVoiceLink => ({
  status: "error",
  error,
  sideChatThreadId: sideChatOf(state),
});

function isOutgoingConfirmed(
  item: ThreadVoiceOutgoing,
  context: {
    readonly replied: boolean;
    readonly replyId: string | null;
    readonly runId: string | null;
    readonly startedWorking: boolean;
  },
): boolean {
  if (!item.delivered) return false;
  if (context.replied && context.replyId !== (item.afterReplyId ?? null)) return true;
  if (context.runId !== null) return context.runId !== (item.afterRunId ?? null);
  return context.startedWorking;
}

function observeCompanion(
  state: ThreadVoiceSessionState,
  companion: CompanionVoiceSnapshot,
): ThreadVoiceSessionState {
  const reply = companion.latestReply;
  const working = companion.status === "working";
  const startedWorking = working && !state.lastCompanionWorking;
  const replied = reply !== null && !working && reply.id !== state.lastCompanionMessageId;
  const runId =
    companion.latestRunId === undefined ? state.lastCompanionRunId : companion.latestRunId;
  const awaiting = state.awaitingReply;
  const failedNewRun =
    companion.status === "error" &&
    (companion.latestRunId === undefined || companion.latestRunId !== awaiting?.afterRunId);
  const nextAwaiting =
    awaiting === null ||
    (reply !== null && !working && reply.id !== awaiting.afterReplyId) ||
    companion.status === "needs-input" ||
    failedNewRun ||
    (awaiting.sawWork && !working)
      ? null
      : working && !awaiting.sawWork
        ? { ...awaiting, sawWork: true }
        : awaiting;
  const confirmContext = { replied, replyId: reply?.id ?? null, runId, startedWorking };
  let acknowledged = state.acknowledged;
  const outgoing: Array<ThreadVoiceOutgoing> = [];
  for (const item of state.outgoing) {
    if (isOutgoingConfirmed(item, confirmContext)) {
      if (item.kind === "briefing") acknowledged = mergeBriefedCursor(acknowledged, item.cursor);
    } else {
      outgoing.push(item);
    }
  }
  const ackChanged = !sameBriefedCursor(acknowledged, state.acknowledged);
  const runChanged = runId !== state.lastCompanionRunId;
  const workingChanged = working !== state.lastCompanionWorking;
  if (
    !replied &&
    nextAwaiting === awaiting &&
    !ackChanged &&
    !runChanged &&
    !workingChanged &&
    outgoing.length === state.outgoing.length
  ) {
    return state;
  }
  return {
    ...state,
    awaitingReply: nextAwaiting,
    acknowledged,
    outgoing,
    lastCompanionRunId: runId,
    lastCompanionWorking: working,
    ...(replied
      ? {
          lastCompanionMessageId: reply.id,
          lastCompanionText: reply.text,
        }
      : {}),
  };
}

export function threadVoiceReducer(
  state: ThreadVoiceSessionState | null,
  action: ThreadVoiceAction,
): ThreadVoiceSessionState | null {
  if (action.type === "opened") {
    return {
      parent: action.parent,
      link: { status: "starting" },
      briefed: EMPTY_BRIEFED_CURSOR,
      acknowledged: EMPTY_BRIEFED_CURSOR,
      outgoing: [],
      awaitingReply: null,
      failedUserTranscript: null,
      lastSpokenMessageId: null,
      lastUserTranscript: null,
      lastCompanionMessageId: null,
      lastCompanionText: null,
      lastCompanionRunId: null,
      lastCompanionWorking: false,
    };
  }
  if (state === null) return null;
  switch (action.type) {
    case "bound": {
      const reply = action.companionReply;
      return {
        ...state,
        link: { status: "ready", sideChatThreadId: action.sideChatThreadId },
        briefed: action.acknowledged,
        acknowledged: action.acknowledged,
        lastCompanionMessageId: reply?.id ?? null,
        lastCompanionText: reply?.text ?? null,
        lastCompanionRunId: action.companionRunId ?? null,
        lastCompanionWorking: false,
        lastSpokenMessageId: action.replyIsCurrent ? null : (reply?.id ?? null),
      };
    }
    case "failed":
      return { ...state, link: linkError(state, action.error) };
    case "briefing-claimed":
      return { ...state, briefed: mergeBriefedCursor(state.briefed, action.cursor) };
    case "user-spoke":
      return { ...state, lastUserTranscript: action.transcript };
    case "sent":
      return {
        ...state,
        outgoing: [
          ...state.outgoing,
          {
            ...action.outgoing,
            afterRunId: action.outgoing.afterRunId ?? state.lastCompanionRunId,
            afterReplyId: action.outgoing.afterReplyId ?? state.lastCompanionMessageId,
          },
        ],
        awaitingReply: state.awaitingReply ?? {
          afterReplyId: state.lastCompanionMessageId,
          afterRunId: state.lastCompanionRunId,
          sawWork: false,
        },
      };
    case "send-failed":
      return {
        ...state,
        link: linkError(state, action.error),
        briefed: recomputeBriefed(state.acknowledged, state.outgoing),
        failedUserTranscript: action.transcript ?? state.failedUserTranscript,
      };
    case "delivered": {
      const delivered = state.outgoing.find((outgoing) => outgoing.messageId === action.messageId);
      if (delivered === undefined || delivered.delivered) return state;
      return {
        ...state,
        outgoing: state.outgoing.map((outgoing) =>
          outgoing === delivered ? { ...outgoing, delivered: true } : outgoing,
        ),
      };
    }
    case "rejected": {
      const rejected = state.outgoing.find((outgoing) => outgoing.messageId === action.messageId);
      if (rejected === undefined) return state;
      const remaining = state.outgoing.filter((outgoing) => outgoing !== rejected);
      return {
        ...state,
        link: linkError(state, action.error),
        outgoing: remaining,
        awaitingReply: null,
        briefed: recomputeBriefed(state.acknowledged, remaining),
        failedUserTranscript:
          rejected.kind === "user" ? rejected.transcript : state.failedUserTranscript,
      };
    }
    case "retried": {
      const sideChatThreadId = sideChatOf(state);
      return state.link.status !== "error" || sideChatThreadId === null
        ? state
        : { ...state, link: { status: "ready", sideChatThreadId }, failedUserTranscript: null };
    }
    case "companion-observed":
      return observeCompanion(state, action.companion);
    case "spoken":
      return { ...state, lastSpokenMessageId: action.messageId };
    case "unspoken":
      return state.lastSpokenMessageId === action.messageId
        ? { ...state, lastSpokenMessageId: null }
        : state;
  }
}
