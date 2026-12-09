import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  EnvironmentId,
  MessageId,
  ThreadId,
  type ReadAloudSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { VoiceInputTarget } from "../voice-input/voiceInputSession";
import {
  createThreadVoiceController,
  threadVoiceOwnerKey,
  type ThreadVoiceSettings,
} from "./threadVoiceController";
import type {
  CompanionVoiceSnapshot,
  ParentVoiceSnapshot,
  ThreadVoiceParent,
} from "./threadVoiceModel";
import type { ThreadVoiceChatRecord } from "./threadVoiceStorage";

const environmentId = EnvironmentId.make("env");
const parent: ThreadVoiceParent = { environmentId, threadId: ThreadId.make("parent") };
const settings = {
  runtimeMode: "full-access",
  modelSelection: { instanceId: "codex", model: "gpt" },
} as unknown as ThreadVoiceSettings;
const IDLE_VOICE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

function harness(options: { readonly readAloud?: ReadAloudSettings } = {}) {
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const parents = new Map<string, ParentVoiceSnapshot>();
  const companions = new Map<string, CompanionVoiceSnapshot>();
  const stored = new Map<string, ThreadVoiceChatRecord>();
  const queued = new Set<MessageId>();
  const sent: Array<{ readonly threadId: string; readonly text: string }> = [];
  const forks: Array<string> = [];
  let voice: { ownerKey: string | null; state: VoiceInputState } = {
    ownerKey: null,
    state: IDLE_VOICE,
  };
  let target: VoiceInputTarget | null = null;
  let reading: ReadAloudState = { id: null, status: "idle" };
  const reads: Array<{
    readonly id: string;
    readonly settings: ReadAloudSettings;
    done: Promise<void>;
  }> = [];
  let failNextRead = false;
  let sequence = 0;

  const controller = createThreadVoiceController({
    storage: {
      read: async (key) => stored.get(key) ?? null,
      write: async (key, record) => {
        if (record === null) stored.delete(key);
        else stored.set(key, record);
      },
    },
    threads: {
      readParent: (ref) => parents.get(ref.threadId) ?? null,
      readCompanion: (ref) => companions.get(ref.threadId) ?? null,
      sideChatExists: async (ref) => companions.has(ref.threadId),
      watch: (_ref, onChange) => {
        listeners.add(onChange);
        return () => listeners.delete(onChange);
      },
      forkSideChat: async () => {
        const threadId = ThreadId.make(`side-${forks.length + 1}`);
        forks.push(threadId);
        companions.set(threadId, { working: false, latestReply: null });
        return threadId;
      },
      send: async (ref, text) => {
        const messageId = MessageId.make(`out-${++sequence}`);
        queued.add(messageId);
        sent.push({ threadId: ref.threadId, text });
        return messageId;
      },
      isQueued: (messageId) => queued.has(messageId),
      watchOutbox: (onChange) => {
        listeners.add(onChange);
        return () => listeners.delete(onChange);
      },
    },
    voiceInput: {
      start: async (next) => {
        target = next;
        voice = { ownerKey: next.ownerKey, state: { ...IDLE_VOICE, phase: "recording" } };
        notify();
      },
      stop: () => {
        voice = { ...voice, state: { ...IDLE_VOICE, phase: "transcribing" } };
        notify();
      },
      cancel: () => {
        voice = { ...voice, state: IDLE_VOICE };
        notify();
      },
      getSnapshot: () => voice,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    readAloud: {
      start: (id, _text, readSettings) => {
        const failed = failNextRead;
        failNextRead = false;
        reading = failed ? { id, status: "error", error: "offline" } : { id, status: "playing" };
        const done = Promise.resolve();
        reads.push({ id, settings: readSettings, done });
        notify();
        return done;
      },
      stop: () => {
        reading = { id: null, status: "idle" };
        notify();
      },
      pause: () => {
        reading = { ...reading, status: "paused" };
        notify();
      },
      resume: async () => {
        reading = { ...reading, status: "playing" };
        notify();
      },
      getSnapshot: () => reading,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    readAloudSettings: () => options.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS,
    describeError: (error) => String(error),
  });

  return {
    controller,
    sent,
    forks,
    stored,
    reads,
    setParent(snapshot: ParentVoiceSnapshot) {
      parents.set(parent.threadId, snapshot);
      notify();
    },
    setCompanion(threadId: string, snapshot: CompanionVoiceSnapshot) {
      companions.set(threadId, snapshot);
      notify();
    },
    deliverAll() {
      queued.clear();
      notify();
    },
    /** The transcriber finishing: it hands the text to the target, then goes idle. */
    finishTranscript(text: string) {
      target?.commitDraft(text, { start: 0, end: text.length });
      voice = { ...voice, state: IDLE_VOICE };
      notify();
    },
    failNextRead() {
      failNextRead = true;
    },
  };
}

const idleParent = (reply: string, id = "m1"): ParentVoiceSnapshot => ({
  title: "Fix login",
  status: "idle",
  latestReply: { id, text: reply },
  pending: null,
});

describe("thread voice controller", () => {
  it("forks a side chat, briefs it, and speaks the TL;DR with the phone voice", async () => {
    const h = harness();
    h.setParent(idleParent("The cookie bug is fixed."));
    await h.controller.open(parent, settings);

    expect(h.forks).toEqual(["side-1"]);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.text).toContain("The cookie bug is fixed.");
    expect(h.controller.getSnapshot().status).toBe("queued");

    h.deliverAll();
    h.setCompanion("side-1", { working: false, latestReply: { id: "c1", text: "All fixed." } });
    expect(h.reads.map((read) => read.id)).toEqual([`${threadVoiceOwnerKey(parent)}:c1`]);
    expect(h.reads[0]?.settings).toMatchObject({ provider: "system", backgroundPlayback: true });
    expect(h.controller.getSnapshot().status).toBe("speaking");
  });

  it("sends what the user says to the side chat", async () => {
    const h = harness();
    h.setParent(idleParent("Done."));
    await h.controller.open(parent, settings);
    h.deliverAll();

    h.controller.tap();
    expect(h.controller.getSnapshot().status).toBe("listening");
    h.controller.tap();
    expect(h.controller.getSnapshot().status).toBe("transcribing");
    h.finishTranscript("tell it to open a PR");

    expect(h.sent.at(-1)?.threadId).toBe("side-1");
    expect(h.sent.at(-1)?.text).toContain('The user said: "tell it to open a PR"');
    expect(h.controller.getSnapshot().session?.lastUserTranscript).toBe("tell it to open a PR");
  });

  it("briefs a new parent reply or question once, holding it while the user talks", async () => {
    const h = harness();
    h.setParent(idleParent("First."));
    await h.controller.open(parent, settings);
    h.deliverAll();

    h.controller.tap();
    h.setParent(idleParent("Second turn done.", "m2"));
    expect(h.sent).toHaveLength(1);

    h.finishTranscript("what changed?");
    expect(h.sent.map((sent) => sent.text)).toEqual([
      expect.stringContaining("First."),
      expect.stringContaining("what changed?"),
      expect.stringContaining("Second turn done."),
    ]);

    h.setParent({
      ...idleParent("Second turn done.", "m2"),
      status: "needs-input",
      pending: { kind: "question", requestId: "r1", questions: [] },
    });
    h.setParent({
      ...idleParent("Second turn done.", "m2"),
      status: "needs-input",
      pending: { kind: "question", requestId: "r1", questions: [] },
    });
    expect(h.sent).toHaveLength(4);
    expect(h.sent[3]?.text).toContain("request r1");
  });

  it("stops speaking and starts listening in one tap", async () => {
    const h = harness();
    h.setParent(idleParent("Done."));
    await h.controller.open(parent, settings);
    h.deliverAll();
    h.setCompanion("side-1", { working: false, latestReply: { id: "c1", text: "Done." } });
    expect(h.controller.getSnapshot().status).toBe("speaking");

    h.controller.tap();
    expect(h.controller.getSnapshot().status).toBe("listening");
  });

  it("falls back to the phone voice once when the server voice fails", async () => {
    const h = harness({
      readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "elevenlabs", voice: "rachel" },
    });
    h.setParent(idleParent("Done."));
    await h.controller.open(parent, settings);
    h.deliverAll();
    h.failNextRead();
    h.setCompanion("side-1", { working: false, latestReply: { id: "c1", text: "Done." } });
    await h.reads[0]?.done;

    expect(h.reads.map((read) => read.settings.provider)).toEqual(["elevenlabs", "system"]);
  });

  it("reuses the parent's side chat and starts a new one after a reset", async () => {
    const h = harness();
    h.setParent(idleParent("Done."));
    await h.controller.open(parent, settings);
    h.deliverAll();
    h.setCompanion("side-1", { working: false, latestReply: { id: "c1", text: "Done." } });
    h.controller.end();

    await h.controller.open(parent, settings);
    expect(h.forks).toEqual(["side-1"]);
    // The parent has not moved since the last TL;DR, so it is spoken again rather than re-asked.
    expect(h.sent).toHaveLength(1);
    expect(h.reads.at(-1)?.id).toBe(`${threadVoiceOwnerKey(parent)}:c1`);

    await h.controller.reset();
    expect(h.forks).toEqual(["side-1", "side-2"]);
    expect(h.sent.at(-1)?.threadId).toBe("side-2");
  });
});
