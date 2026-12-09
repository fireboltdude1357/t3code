import { DEFAULT_READ_ALOUD_SETTINGS, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  detectParentVoiceUpdate,
  latestCompletedReply,
  resolveThreadVoiceEffectiveStatus,
  resolveThreadVoiceReadAloudSettings,
  resolveThreadVoiceTapAction,
  threadVoiceReducer,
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
  it("briefs a finished reply once", () => {
    expect(detectParentVoiceUpdate(null, snapshot())?.key).toBe("msg:m1");
    expect(detectParentVoiceUpdate("msg:m1", snapshot())).toBeNull();
  });

  it("waits for a running thread to finish before briefing its reply", () => {
    expect(detectParentVoiceUpdate(null, snapshot({ status: "running" }))).toBeNull();
  });

  it("briefs a new question ahead of the reply", () => {
    const update = detectParentVoiceUpdate(
      "msg:m1",
      snapshot({
        status: "needs-input",
        pending: { kind: "question", requestId: "r1", questions: [] },
      }),
    );
    expect(update).toMatchObject({ kind: "pending", key: "req:r1" });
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

describe("tap action", () => {
  const status = (input: Partial<Parameters<typeof resolveThreadVoiceEffectiveStatus>[0]>) =>
    resolveThreadVoiceEffectiveStatus({
      link: "ready",
      voicePhase: null,
      readAloud: null,
      queued: false,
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
    [{ queued: true }, "queued", "none"],
    [{ companionWorking: true }, "thinking", "none"],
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
    });

  it("speaks a reused reply only when it is still current", () => {
    expect(bound(true)?.lastSpokenMessageId).toBeNull();
    expect(bound(false)?.lastSpokenMessageId).toBe("c1");
  });

  it("holds a deferred briefing and claims its key", () => {
    const update = { kind: "reply" as const, key: "msg:m2", reply: { id: "m2", text: "Hi" } };
    const deferred = threadVoiceReducer(bound(false), { type: "briefing-deferred", update });
    expect(deferred).toMatchObject({ pendingBriefing: update, lastBriefedParentKey: "msg:m2" });
    expect(
      threadVoiceReducer(deferred, { type: "briefed", key: "msg:m2" })?.pendingBriefing,
    ).toBeNull();
  });
});
