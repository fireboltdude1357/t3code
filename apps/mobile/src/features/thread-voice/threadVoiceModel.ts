import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { VoiceInputPhase } from "@t3tools/client-runtime/voice-input";
import type {
  EnvironmentId,
  MessageId,
  OrchestrationV2ConversationMessage,
  ReadAloudSettings,
  ThreadId,
} from "@t3tools/contracts";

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

export type ParentVoiceUpdate =
  | { readonly kind: "reply"; readonly key: string; readonly reply: VoiceReply }
  | { readonly kind: "pending"; readonly key: string; readonly pending: ParentVoicePending };

/** The companion side chat as Voice Mode reads it: whether it is answering, and its last answer. */
export type CompanionVoiceSnapshot = {
  readonly working: boolean;
  readonly latestReply: VoiceReply | null;
};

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
  return {
    working: isThreadWorking(input.shell),
    latestReply: latestCompletedReply(input.messages),
  };
}

/**
 * What the companion should hear about next: an open question or approval first, then the reply
 * of a finished turn. Replies wait while the thread still runs, so mid-turn commentary is skipped.
 */
export function currentParentVoiceUpdate(snapshot: ParentVoiceSnapshot): ParentVoiceUpdate | null {
  if (snapshot.pending) {
    return { kind: "pending", key: `req:${snapshot.pending.requestId}`, pending: snapshot.pending };
  }
  if (snapshot.status !== "running" && snapshot.latestReply) {
    return { kind: "reply", key: `msg:${snapshot.latestReply.id}`, reply: snapshot.latestReply };
  }
  return null;
}

export function detectParentVoiceUpdate(
  lastBriefedKey: string | null,
  snapshot: ParentVoiceSnapshot,
): ParentVoiceUpdate | null {
  const update = currentParentVoiceUpdate(snapshot);
  return update === null || update.key === lastBriefedKey ? null : update;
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
  readonly queued: boolean;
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
  if (input.queued) return "queued";
  if (input.companionWorking) return "thinking";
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

export type ThreadVoiceSessionState = {
  readonly parent: ThreadVoiceParent;
  readonly link: ThreadVoiceLink;
  /** A parent update that arrived while the user was talking; sent once they finish. */
  readonly pendingBriefing: ParentVoiceUpdate | null;
  readonly lastBriefedParentKey: string | null;
  readonly lastSpokenMessageId: string | null;
  readonly lastUserTranscript: string | null;
  readonly lastCompanionMessageId: string | null;
  readonly lastCompanionText: string | null;
  readonly pendingOutboxMessageId: MessageId | null;
};

export type ThreadVoiceAction =
  | { readonly type: "opened"; readonly parent: ThreadVoiceParent }
  | {
      readonly type: "bound";
      readonly sideChatThreadId: ThreadId;
      /** The side chat's last reply when it is reused; spoken only when it is still current. */
      readonly companionReply: VoiceReply | null;
      readonly replyIsCurrent: boolean;
    }
  | { readonly type: "failed"; readonly error: string }
  /** Claimed before the send, so a change that lands meanwhile does not brief twice. */
  | { readonly type: "briefed"; readonly key: string | null }
  | { readonly type: "briefing-deferred"; readonly update: ParentVoiceUpdate }
  | { readonly type: "user-spoke"; readonly transcript: string }
  | { readonly type: "queued"; readonly messageId: MessageId }
  | { readonly type: "delivered" }
  | { readonly type: "companion-replied"; readonly reply: VoiceReply }
  | { readonly type: "spoken"; readonly messageId: string };

export function sideChatOf(state: ThreadVoiceSessionState | null): ThreadId | null {
  if (state === null || state.link.status === "starting") return null;
  return state.link.sideChatThreadId;
}

export function threadVoiceReducer(
  state: ThreadVoiceSessionState | null,
  action: ThreadVoiceAction,
): ThreadVoiceSessionState | null {
  if (action.type === "opened") {
    return {
      parent: action.parent,
      link: { status: "starting" },
      pendingBriefing: null,
      lastBriefedParentKey: null,
      lastSpokenMessageId: null,
      lastUserTranscript: null,
      lastCompanionMessageId: null,
      lastCompanionText: null,
      pendingOutboxMessageId: null,
    };
  }
  if (state === null) return null;
  switch (action.type) {
    case "bound": {
      const reply = action.companionReply;
      return {
        ...state,
        link: { status: "ready", sideChatThreadId: action.sideChatThreadId },
        lastCompanionMessageId: reply?.id ?? null,
        lastCompanionText: reply?.text ?? null,
        lastSpokenMessageId: action.replyIsCurrent ? null : (reply?.id ?? null),
      };
    }
    case "failed":
      return {
        ...state,
        link: { status: "error", error: action.error, sideChatThreadId: sideChatOf(state) },
        pendingOutboxMessageId: null,
      };
    case "briefed":
      return {
        ...state,
        lastBriefedParentKey: action.key ?? state.lastBriefedParentKey,
        pendingBriefing: null,
      };
    case "briefing-deferred":
      return {
        ...state,
        pendingBriefing: action.update,
        lastBriefedParentKey: action.update.key,
      };
    case "user-spoke":
      return { ...state, lastUserTranscript: action.transcript };
    case "queued": {
      const sideChatThreadId = sideChatOf(state);
      return {
        ...state,
        // A send that went through clears an earlier send's error.
        link: sideChatThreadId === null ? state.link : { status: "ready", sideChatThreadId },
        pendingOutboxMessageId: action.messageId,
      };
    }
    case "delivered":
      return state.pendingOutboxMessageId === null
        ? state
        : { ...state, pendingOutboxMessageId: null };
    case "companion-replied":
      return state.lastCompanionMessageId === action.reply.id
        ? state
        : {
            ...state,
            lastCompanionMessageId: action.reply.id,
            lastCompanionText: action.reply.text,
          };
    case "spoken":
      return { ...state, lastSpokenMessageId: action.messageId };
  }
}
