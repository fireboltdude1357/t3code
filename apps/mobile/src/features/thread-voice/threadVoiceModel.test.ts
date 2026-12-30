import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { describe, expect, it } from "vite-plus/test";

import {
  detectParentVoiceUpdate,
  EMPTY_BRIEFED_CURSOR,
  extractCompanionVoiceSnapshot,
  latestCompletedReply,
  resolveThreadVoiceEffectiveStatus,
  resolveThreadVoiceReadAloudSettings,
  resolveThreadVoiceTapAction,
  threadVoiceReducer,
  type CompanionVoiceSnapshot,
  type ParentVoiceSnapshot,
} from "./threadVoiceModel";

const snapshot = (overrides: Partial<ParentVoiceSnapshot> = {}): ParentVoiceSnapshot => ({
  title: "Fix login",
  status: "idle",
  latestReply: { id: "m1", text: "Done." },
  pending: null,
  ...overrides,
});

describe("detectParentVoiceUpdate", () => {
  const briefedM1 = { replyId: "m1", requestId: null };
  const question = snapshot({
    status: "needs-input",
    pending: { kind: "question", requestId: "r1", questions: [] },
  });

  it("briefs a finished reply once", () => {
    expect(detectParentVoiceUpdate(EMPTY_BRIEFED_CURSOR, snapshot())?.cursor).toEqual(briefedM1);
    expect(detectParentVoiceUpdate(briefedM1, snapshot())).toBeNull();
  });

  it("waits for a running thread to finish before briefing its reply", () => {
    expect(
      detectParentVoiceUpdate(EMPTY_BRIEFED_CURSOR, snapshot({ status: "running" })),
    ).toBeNull();
  });

  it("briefs a new question ahead of the reply", () => {
    expect(detectParentVoiceUpdate(briefedM1, question)).toMatchObject({
      kind: "pending",
      cursor: { replyId: "m1", requestId: "r1" },
    });
  });

  it("does not repeat the reply once its question is answered", () => {
    expect(detectParentVoiceUpdate({ replyId: "m1", requestId: "r1" }, snapshot())).toBeNull();
  });

  it("ignores streaming and empty assistant messages", () => {
    expect(
      latestCompletedReply([
        { id: "m1", role: "assistant", text: "First.", streaming: false },
        { id: "m2", role: "assistant", text: "  ", streaming: false },
        { id: "m3", role: "assistant", text: "Still typ", streaming: true },
        { id: "m4", role: "user", text: "Thanks", streaming: false },
      ] as never),
    ).toEqual({ id: "m1", text: "First." });
  });
});

describe("resolveThreadVoiceReadAloudSettings", () => {
  it("speaks with the phone's voice when Read Aloud is off", () => {
    expect(resolveThreadVoiceReadAloudSettings(DEFAULT_READ_ALOUD_SETTINGS)).toMatchObject({
      provider: "system",
      backgroundPlayback: true,
    });
  });

  it("keeps a chosen voice and forces background playback", () => {
    const saved = {
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "elevenlabs" as const,
      voice: "rachel",
      speed: 1.25,
      backgroundPlayback: false,
    };
    expect(resolveThreadVoiceReadAloudSettings(saved)).toEqual({
      ...saved,
      backgroundPlayback: true,
    });
  });
});

describe("extractCompanionVoiceSnapshot", () => {
  const shell = {
    title: "Voice Mode",
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    remoteWorking: false,
  } as never;
  const status = (overrides: object) =>
    extractCompanionVoiceSnapshot({
      shell: { ...(shell as object), ...overrides } as never,
      messages: [],
    }).status;

  it("tells an approval or question apart from a failed or finished run", () => {
    expect(status({})).toBe("idle");
    expect(status({ remoteWorking: true })).toBe("working");
    expect(status({ hasPendingApprovals: true })).toBe("needs-input");
    expect(status({ latestRun: { runId: "r", status: "failed" } })).toBe("error");
  });
});

describe("tap action", () => {
  const status = (input: Partial<Parameters<typeof resolveThreadVoiceEffectiveStatus>[0]>) =>
    resolveThreadVoiceEffectiveStatus({
      link: "ready",
      voicePhase: null,
      readAloud: null,
      delivery: "idle",
      awaitingReply: false,
      companionWorking: false,
      hasReply: true,
      ...input,
    });

  it.each([
    [{ voicePhase: "recording" as const }, "listening", "stop-recording"],
    [{ readAloud: "playing" as const }, "speaking", "interrupt-and-record"],
    [{ readAloud: "paused" as const }, "paused", "start-recording"],
    [{}, "ready", "start-recording"],
    [{ voicePhase: "transcribing" as const }, "transcribing", "none"],
    [{ delivery: "offline" as const }, "queued", "none"],
    [{ delivery: "sending" as const }, "thinking", "none"],
    [{ awaitingReply: true }, "thinking", "none"],
    [{ companionWorking: true }, "thinking", "none"],
    [{ readAloud: "error" as const }, "ready", "start-recording"],
    [{ link: "starting" as const }, "starting", "none"],
  ])("%o is %s and taps to %s", (input, expectedStatus, action) => {
    expect(status(input)).toBe(expectedStatus);
    expect(resolveThreadVoiceTapAction(status(input))).toBe(action);
  });
});

describe("threadVoiceReducer", () => {
  const parent = { environmentId: "env" as never, threadId: ThreadId.make("parent") };
  const bound = (replyIsCurrent: boolean) =>
    threadVoiceReducer(threadVoiceReducer(null, { type: "opened", parent }), {
      type: "bound",
      sideChatThreadId: ThreadId.make("side"),
      companionReply: { id: "c1", text: "Earlier TL;DR." },
      replyIsCurrent,
      acknowledged: EMPTY_BRIEFED_CURSOR,
    });

  it("speaks a reused reply only when it is still current", () => {
    expect(bound(true)?.lastSpokenMessageId).toBeNull();
    expect(bound(false)?.lastSpokenMessageId).toBe("c1");
  });

  it("waits for an answer until the companion replies or its run ends", () => {
    const sent = threadVoiceReducer(bound(false), {
      type: "sent",
      outgoing: { messageId: "out-1" as never, delivered: false, kind: "user", transcript: "Hi" },
    });
    const observe = (state: typeof sent, companion: CompanionVoiceSnapshot) =>
      threadVoiceReducer(state, { type: "companion-observed", companion });
    // The earlier reply is not an answer to this message.
    const earlier = { id: "c1", text: "Earlier TL;DR." };
    expect(observe(sent, { status: "idle", latestReply: earlier })?.awaitingReply).not.toBeNull();
    const working = observe(sent, { status: "working", latestReply: null });
    expect(working?.awaitingReply).toEqual({
      afterReplyId: "c1",
      afterRunId: null,
      sawWork: true,
    });
    expect(observe(working, { status: "idle", latestReply: null })?.awaitingReply).toBeNull();
    // A companion run that fails before working is observed still unlocks the talk button.
    expect(
      observe(sent, { status: "error", latestReply: earlier, latestRunId: "run-2" })?.awaitingReply,
    ).toBeNull();
    expect(observe(sent, { status: "idle", latestReply: { id: "c2", text: "Hi." } })).toMatchObject(
      {
        awaitingReply: null,
        lastCompanionMessageId: "c2",
      },
    );
  });

  it("does not roll back an earlier acknowledged briefing when a later briefing is rejected", () => {
    const first = { replyId: "m1", requestId: null };
    const second = { replyId: "m1", requestId: "q1" };
    let state = bound(false);
    state = threadVoiceReducer(state, { type: "briefing-claimed", cursor: first });
    state = threadVoiceReducer(state, {
      type: "sent",
      outgoing: { messageId: "out-1" as never, delivered: false, kind: "briefing", cursor: first },
    });
    state = threadVoiceReducer(state, { type: "delivered", messageId: "out-1" as never });
    state = threadVoiceReducer(state, {
      type: "companion-observed",
      companion: { status: "working", latestReply: null, latestRunId: "run-1" },
    });
    expect(state?.acknowledged).toEqual(first);

    state = threadVoiceReducer(state, { type: "briefing-claimed", cursor: second });
    state = threadVoiceReducer(state, {
      type: "sent",
      outgoing: { messageId: "out-2" as never, delivered: false, kind: "briefing", cursor: second },
    });
    state = threadVoiceReducer(state, {
      type: "rejected",
      messageId: "out-2" as never,
      error: "Rejected",
    });
    expect(state?.acknowledged).toEqual(first);
    expect(state?.briefed).toEqual(first);
  });
});
