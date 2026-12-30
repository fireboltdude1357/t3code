import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildVoiceBriefingPrompt,
  buildVoiceFollowUpPrompt,
  buildVoiceParentUpdatePrompt,
  trimForVoicePrompt,
  VOICE_PROMPT_REPLY_LIMIT,
} from "./threadVoicePrompts";

const parentThreadId = ThreadId.make("thread-parent");

describe("thread voice prompts", () => {
  it("briefs with the parent's id, rules, question, and latest reply", () => {
    const prompt = buildVoiceBriefingPrompt({
      parentThreadId,
      snapshot: {
        title: "Fix login",
        status: "needs-input",
        latestReply: { id: "m1", text: "I found the bug in the session cookie." },
        pending: {
          kind: "question",
          requestId: "req-7",
          questions: [{ question: "Ship the fix?", options: ["Yes", "No"] }],
        },
      },
    });
    expect(prompt).toContain("2 to 4 short");
    expect(prompt).toContain(`t3_thread_send or t3_pending_request on ${parentThreadId}`);
    expect(prompt).toContain("Never edit files");
    expect(prompt).toContain("Answer immediately from this message in one turn.");
    expect(prompt).toContain("(including unslop)");
    expect(prompt).toContain("request req-7");
    expect(prompt).toContain("Ship the fix? Options: Yes; No.");
    expect(prompt).toContain("I found the bug in the session cookie.");
  });

  it("sends the user's words with a fresh status", () => {
    const prompt = buildVoiceFollowUpPrompt({
      transcript: "  tell it to ship  ",
      snapshot: { title: "Fix login", status: "running", latestReply: null, pending: null },
    });
    expect(prompt).toContain('The user said: "tell it to ship"');
    expect(prompt).toContain('Main thread "Fix login" is still working.');
    expect(prompt).toContain("Do not read files, skills, or style guides");
    expect(prompt).toContain("Call a tool only to act on the main thread");
  });

  it("marks parent updates as automatic", () => {
    const prompt = buildVoiceParentUpdatePrompt({
      update: {
        kind: "reply",
        cursor: { replyId: "m2", requestId: null },
        reply: { id: "m2", text: "Tests pass." },
      },
      snapshot: null,
    });
    expect(prompt).toContain("Automatic update, not from the user.");
    expect(prompt).toContain("Tests pass.");
  });

  it("keeps a long reply's opening and ending within the limit", () => {
    const text = `START ${"x".repeat(10_000)} END`;
    const trimmed = trimForVoicePrompt(text);
    expect(trimmed.length).toBeLessThanOrEqual(VOICE_PROMPT_REPLY_LIMIT);
    expect(trimmed.startsWith("START")).toBe(true);
    expect(trimmed.endsWith("END")).toBe(true);
  });
});
