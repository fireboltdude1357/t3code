import type { ReadAloudState } from "@t3tools/client-runtime/read-aloud";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_READ_ALOUD_SETTINGS, type ReadAloudSettings } from "@t3tools/contracts/readAloud";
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
const parentKey = `${environmentId}:${parent.threadId}`;
const settings = {
  runtimeMode: "full-access",
  modelSelection: { instanceId: "codex", model: "gpt" },
} as unknown as ThreadVoiceSettings;
const IDLE_VOICE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const readId = (messageId: string) => `${threadVoiceOwnerKey(parent)}:${messageId}`;

function deferred<A = void>() {
  let resolve: (value: A) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<A>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function harness(options: { readonly readAloud?: ReadAloudSettings } = {}) {
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const parents = new Map<string, ParentVoiceSnapshot>();
  const companions = new Map<string, CompanionVoiceSnapshot>();
  const stored = new Map<string, ThreadVoiceChatRecord>();
  const queued = new Set<MessageId>();
  const retrying = new Set<MessageId>();
  const rejections = new Map<string, { readonly messageId: MessageId; readonly error: string }>();
  const sent: Array<{ readonly threadId: string; readonly text: string; readonly id: MessageId }> =
    [];
  const forks: Array<{ readonly threadId: string; readonly voiceCompanion: boolean }> = [];
  const lookupCalls: Array<{
    readonly threadId: ThreadId;
    readonly voiceCompanion?: boolean | undefined;
  }> = [];
  const events: Array<string> = [];
  const warmed: Array<ReadAloudSettings> = [];
  let lookup: ((threadId: string) => Promise<boolean>) | null = null;
  let storageGate: Promise<void> | null = null;
  let sendGate: Promise<void> | null = null;
  let voice: { ownerKey: string | null; state: VoiceInputState } = {
    ownerKey: null,
    state: IDLE_VOICE,
  };
  let target: VoiceInputTarget | null = null;
  let voiceStarts = 0;
  let reading: ReadAloudState = { id: null, status: "idle" };
  const reads: Array<{
    readonly id: string;
    readonly text: string;
    readonly settings: ReadAloudSettings;
  }> = [];
  let failNextRead = false;
  let pauseNextRead = false;
  let readGate: Promise<void> | null = null;
  let stops = 0;
  let sequence = 0;
  // Every read and send the controller starts, so a test can await them instead of the clock.
  const pending: Array<Promise<unknown>> = [];
  const track = <A>(promise: Promise<A>) => {
    pending.push(promise);
    return promise;
  };

  const controller = createThreadVoiceController({
    storage: {
      read: async (key) => stored.get(key) ?? null,
      write: async (key, record) => {
        if (storageGate) await storageGate;
        if (record === null) stored.delete(key);
        else stored.set(key, record);
      },
    },
    threads: {
      readParent: (ref) => parents.get(ref.threadId) ?? null,
      readCompanion: (ref) => companions.get(ref.threadId) ?? null,
      sideChatExists: async (ref, options) => {
        lookupCalls.push({ threadId: ref.threadId, voiceCompanion: options?.voiceCompanion });
        return lookup ? lookup(ref.threadId) : companions.has(ref.threadId);
      },
      watch: (_ref, onChange) => {
        listeners.add(onChange);
        return () => listeners.delete(onChange);
      },
      forkSideChat: async (_parent, { voiceCompanion }) => {
        const threadId = ThreadId.make(`side-${forks.length + 1}`);
        forks.push({ threadId, voiceCompanion });
        companions.set(threadId, { status: "idle", latestReply: null });
        return threadId;
      },
      send: (ref, text) => {
        const id = MessageId.make(`out-${++sequence}`);
        if (sendGate) {
          const gate = sendGate;
          sendGate = null;
          return track(
            gate.then(() => {
              queued.add(id);
              sent.push({ threadId: ref.threadId, text, id });
              return id;
            }),
          );
        }
        queued.add(id);
        sent.push({ threadId: ref.threadId, text, id });
        return track(Promise.resolve(id));
      },
      delivery: (ref, messageId) => {
        const rejection = rejections.get(ref.threadId);
        if (rejection?.messageId === messageId) {
          return { status: "rejected", error: rejection.error };
        }
        if (!queued.has(messageId)) return { status: "delivered" };
        return { status: retrying.has(messageId) ? "offline" : "sending" };
      },
      clearRejection: (ref, messageId) => {
        if (rejections.get(ref.threadId)?.messageId === messageId) rejections.delete(ref.threadId);
      },
      watchOutbox: (onChange) => {
        listeners.add(onChange);
        return () => listeners.delete(onChange);
      },
    },
    voiceInput: {
      start: async (next) => {
        voiceStarts++;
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
      // Like Read Aloud, the reading is published only after its words are prepared.
      start: (id, text, readSettings) => {
        reads.push({ id, text, settings: readSettings });
        const failed = failNextRead;
        failNextRead = false;
        const paused = pauseNextRead;
        pauseNextRead = false;
        const gate = readGate;
        readGate = null;
        const publish = () => {
          reading = failed
            ? { id, status: "error", error: "offline" }
            : paused
              ? { id, status: "paused" }
              : { id, status: "playing" };
          notify();
        };
        if (gate === null) {
          publish();
          return track(Promise.resolve());
        }
        return track(gate.then(publish));
      },
      stop: () => {
        stops++;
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
    warmReadAloud: (readSettings) => {
      warmed.push(readSettings);
    },
    cueText: (cue) => `cue:${cue}`,
    onEvent: (event) => {
      events.push(event.type === "sent" ? `sent:${event.kind}` : event.type);
    },
    describeError: (error) => (error instanceof Error ? error.message : String(error)),
  });

  return {
    controller,
    sent,
    forks: () => forks.map((fork) => fork.threadId),
    forkOptions: () => forks.map((fork) => fork.voiceCompanion),
    lookupCalls,
    events,
    warmed,
    stored,
    reads,
    view: () => controller.getSnapshot(),
    /** Waits out every read and send started so far, and any they start in turn. */
    async settled() {
      while (pending.length > 0) await Promise.all(pending.splice(0));
    },
    stops: () => stops,
    voiceStarts: () => voiceStarts,
    setParent(snapshot: ParentVoiceSnapshot) {
      parents.set(parent.threadId, snapshot);
      notify();
    },
    setCompanion(threadId: string, snapshot: CompanionVoiceSnapshot) {
      companions.set(threadId, snapshot);
      notify();
    },
    setLookup(next: ((threadId: string) => Promise<boolean>) | null) {
      lookup = next;
    },
    deliverAll() {
      queued.clear();
      notify();
    },
    retry(messageId: MessageId) {
      retrying.add(messageId);
      notify();
    },
    /** The outbox refusing a message for good: it leaves the queue, then the error lands. */
    reject(messageId: MessageId, error: string) {
      queued.delete(messageId);
      notify();
      rejections.set("side-1", { messageId, error });
      notify();
    },
    hasRejection: () => rejections.size > 0,
    holdStorage() {
      const gate = deferred();
      storageGate = gate.promise;
      return () => {
        storageGate = null;
        gate.resolve();
      };
    },
    holdNextSend() {
      const gate = deferred();
      sendGate = gate.promise;
      return () => {
        sendGate = null;
        gate.resolve();
      };
    },
    /** Holds the next reading in preparation, as math and emoji words are made. */
    holdNextRead() {
      const gate = deferred();
      readGate = gate.promise;
      return gate.resolve;
    },
    holdMicElsewhere(held: boolean) {
      voice = held
        ? { ownerKey: "composer:other", state: { ...IDLE_VOICE, phase: "recording" } }
        : { ownerKey: null, state: IDLE_VOICE };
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
    /** The reading playing now comes to its end. */
    finishReading() {
      reading = { id: null, status: "idle" };
      notify();
    },
    cues: () => reads.filter((read) => read.id.startsWith(`${threadVoiceOwnerKey(parent)}:cue:`)),
    pauseNextRead() {
      pauseNextRead = true;
    },
    pauseReading() {
      if (reading.id !== null) {
        reading = { ...reading, status: "paused" };
        notify();
      }
    },
  };
}

const idleParent = (reply: string, id = "m1"): ParentVoiceSnapshot => ({
  title: "Fix login",
  status: "idle",
  latestReply: { id, text: reply },
  pending: null,
});
const asking = (requestId: string, reply = "First.", id = "m1"): ParentVoiceSnapshot => ({
  ...idleParent(reply, id),
  status: "needs-input",
  pending: { kind: "question", requestId, questions: [] },
});
const reply = (id: string, text = "Done."): CompanionVoiceSnapshot => ({
  status: "idle",
  latestReply: { id, text },
});

async function opened(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  h.setParent(idleParent("First."));
  await h.controller.open(parent, settings);
  return h;
}

/** Voice Mode open with the TL;DR delivered and answered, ready to talk. */
async function answered() {
  const h = await opened();
  h.deliverAll();
  h.setCompanion("side-1", reply("c1"));
  await h.settled();
  return h;
}

describe("thread voice controller", () => {
  it("forks a side chat, briefs it, and speaks the TL;DR with the phone voice", async () => {
    const h = await opened();

    expect(h.forks()).toEqual(["side-1"]);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.text).toContain("First.");
    expect(h.view().status).toBe("thinking");

    // Delivered, but the server has not started the companion's run yet.
    h.deliverAll();
    expect(h.view().status).toBe("thinking");

    h.setCompanion("side-1", reply("c1", "All fixed."));
    expect(h.reads.map((read) => read.id)).toEqual([readId("c1")]);
    expect(h.reads[0]?.settings).toMatchObject({ provider: "system", backgroundPlayback: true });
    await h.settled();
    expect(h.view().status).toBe("speaking");
  });

  it("waits for signal only while the outbox is retrying", async () => {
    const h = await opened();
    expect(h.view().status).toBe("thinking");
    h.retry(h.sent[0]!.id);
    expect(h.view().status).toBe("queued");
  });

  it("saves the briefed parent reply only once the companion confirms it", async () => {
    const h = await opened();
    expect(h.stored.get(parentKey)?.briefed).toEqual({ replyId: null, requestId: null });
    // Leaving the outbox alone does not persist: a rejection can land right after removal.
    h.deliverAll();
    await h.settled();
    expect(h.stored.get(parentKey)?.briefed).toEqual({ replyId: null, requestId: null });

    h.setCompanion("side-1", { status: "working", latestReply: null, latestRunId: "run-1" });
    await h.settled();
    expect(h.stored.get(parentKey)?.briefed).toEqual({ replyId: "m1", requestId: null });
  });

  it("sends what the user says to the side chat", async () => {
    const h = await answered();

    h.controller.tap();
    expect(h.view().status).toBe("listening");
    h.controller.tap();
    expect(h.view().status).toBe("transcribing");
    h.finishTranscript("tell it to open a PR");

    expect(h.sent.at(-1)?.threadId).toBe("side-1");
    expect(h.sent.at(-1)?.text).toContain('The user said: "tell it to open a PR"');
    expect(h.view().session?.lastUserTranscript).toBe("tell it to open a PR");
  });

  it("briefs a new parent reply or question once, holding it while the user talks", async () => {
    const h = await answered();

    h.controller.tap();
    h.setParent(idleParent("Second turn done.", "m2"));
    expect(h.sent).toHaveLength(1);

    h.finishTranscript("what changed?");
    await h.settled();
    expect(h.sent.map((sent) => sent.text)).toEqual([
      expect.stringContaining("First."),
      expect.stringContaining("what changed?"),
      expect.stringContaining("Second turn done."),
    ]);

    h.setParent(asking("r1", "Second turn done.", "m2"));
    h.setParent(asking("r1", "Second turn done.", "m2"));
    expect(h.sent).toHaveLength(4);
    expect(h.sent[3]?.text).toContain("request r1");

    // The question is answered; the reply it followed was already briefed.
    h.setParent(idleParent("Second turn done.", "m2"));
    expect(h.sent).toHaveLength(4);
  });

  it("drops a held question that is answered before the user finishes talking", async () => {
    const h = await answered();

    h.controller.tap();
    h.setParent(asking("r1"));
    h.setParent(idleParent("First."));
    h.finishTranscript("never mind");
    await h.settled();

    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]?.text).toContain("never mind");
  });

  it("never sends a held briefing after End", async () => {
    const h = await answered();

    h.controller.tap();
    h.setParent(idleParent("Second turn done.", "m2"));
    h.controller.end();
    await h.settled();

    expect(h.sent).toHaveLength(1);
    expect(h.view().session).toBeNull();
  });

  it("does not reopen when ended while a reset clears the saved chat", async () => {
    const h = await opened();
    const release = h.holdStorage();
    const reset = h.controller.reset();
    h.controller.end();
    release();
    await reset;

    expect(h.view().session).toBeNull();
    expect(h.forks()).toEqual(["side-1"]);
  });

  it("cancels a reply still preparing its words when the user taps to talk", async () => {
    const h = await opened({
      readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "elevenlabs", voice: "rachel" },
    });
    h.deliverAll();
    const prepared = h.holdNextRead();
    h.failNextRead();
    h.setCompanion("side-1", reply("c1"));
    expect(h.reads).toHaveLength(1);

    h.controller.tap();
    expect(h.stops()).toBe(1);
    expect(h.view().status).toBe("listening");
    prepared();
    await h.settled();

    expect(h.reads.map((read) => read.settings.provider)).toEqual(["elevenlabs"]);
    expect(h.view().error).toBeNull();
  });

  it("cancels a reply still preparing its words on End", async () => {
    const h = await opened({
      readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "elevenlabs", voice: "rachel" },
    });
    h.deliverAll();
    const prepared = h.holdNextRead();
    h.failNextRead();
    h.setCompanion("side-1", reply("c1"));

    h.controller.end();
    expect(h.stops()).toBe(1);
    prepared();
    await h.settled();

    expect(h.reads).toHaveLength(1);
  });

  it("stops speaking and starts listening in one tap", async () => {
    const h = await opened();
    h.deliverAll();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    expect(h.view().status).toBe("speaking");

    h.controller.tap();
    expect(h.view().status).toBe("listening");
  });

  it("falls back to the phone voice once when the server voice fails", async () => {
    const h = await opened({
      readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "elevenlabs", voice: "rachel" },
    });
    h.deliverAll();
    h.failNextRead();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    expect(h.reads.map((read) => read.settings.provider)).toEqual(["elevenlabs", "system"]);
    expect(h.view().error).toBeNull();
  });

  it("shows why it could not speak once the phone voice fails too", async () => {
    const h = await opened();
    h.deliverAll();
    h.failNextRead();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    expect(h.view().error).toBe("offline");
    expect(h.view().status).toBe("ready");
    expect(h.cues()).toEqual([]);
  });

  it("keeps what the user said when the outbox refuses it, and resends it on retry", async () => {
    const h = await answered();
    h.controller.tap();
    h.controller.tap();
    h.finishTranscript("open a PR");
    const refused = h.sent.at(-1)!;
    await h.settled();

    h.reject(refused.id, "The thread is archived.");
    expect(h.view().status).toBe("error");
    expect(h.view().error).toBe("The thread is archived.");
    expect(h.view().session?.failedUserTranscript).toBe("open a PR");
    expect(h.hasRejection()).toBe(false);

    h.controller.tap();
    await h.settled();
    expect(h.sent.at(-1)?.text).toContain('The user said: "open a PR"');
    expect(h.sent.at(-1)?.id).not.toBe(refused.id);
    expect(h.view().error).toBeNull();
  });

  it("restores the saved briefing when the outbox refuses it", async () => {
    const h = await opened();
    h.reject(h.sent[0]!.id, "Too long.");
    await h.settled();

    expect(h.view().error).toBe("Too long.");
    expect(h.stored.get(parentKey)?.briefed).toEqual({ replyId: null, requestId: null });

    // Briefings wait out the error, then the full opening briefing goes again on retry.
    h.setParent(idleParent("Second.", "m2"));
    expect(h.sent).toHaveLength(1);
    h.controller.tap();
    await h.settled();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]?.text).toContain("Voice Mode just started.");
    expect(h.sent[1]?.text).toContain("Second.");
  });

  it("reuses the parent's side chat and starts a new one after a reset", async () => {
    const h = await opened();
    h.deliverAll();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    h.controller.end();

    await h.controller.open(parent, settings);
    expect(h.forks()).toEqual(["side-1"]);
    // The parent has not moved since the last TL;DR, so it is spoken again rather than re-asked.
    expect(h.sent).toHaveLength(1);
    expect(h.reads.at(-1)?.id).toBe(readId("c1"));

    await h.controller.reset();
    expect(h.forks()).toEqual(["side-1", "side-2"]);
    expect(h.sent.at(-1)?.threadId).toBe("side-2");
  });

  it("reads a reused chat's reply only after its messages load", async () => {
    const h = await opened();
    h.deliverAll();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    h.controller.end();
    h.setCompanion("side-1", { status: "idle", latestReply: null });

    const loaded = deferred<boolean>();
    h.setLookup(() => loaded.promise);
    const reopening = h.controller.open(parent, settings);
    h.setCompanion("side-1", reply("c1"));
    loaded.resolve(true);
    await reopening;

    expect(h.sent).toHaveLength(1);
    expect(h.view().session?.lastCompanionText).toBe("Done.");
  });

  it("does not speak an old reply when the reopened chat is briefed again", async () => {
    const h = await opened();
    h.deliverAll();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    h.controller.end();
    h.setParent(idleParent("Second.", "m2"));
    const readsBefore = h.reads.length;

    await h.controller.open(parent, settings);
    expect(h.sent).toHaveLength(2);
    expect(h.reads).toHaveLength(readsBefore);
  });

  it("keeps the saved chat when it cannot tell whether it still exists", async () => {
    const h = await opened();
    h.controller.end();
    h.setLookup(async () => {
      throw new Error("No signal.");
    });

    await h.controller.open(parent, settings);
    expect(h.forks()).toEqual(["side-1"]);
    expect(h.view().error).toBe("No signal.");
    expect(h.stored.get(parentKey)?.sideChatThreadId).toBe("side-1");

    h.setLookup(async () => true);
    await h.controller.tap();
    expect(h.forks()).toEqual(["side-1"]);
    expect(h.view().session?.link).toEqual({ status: "ready", sideChatThreadId: "side-1" });
  });

  it("starts a new chat when the saved one is gone", async () => {
    const h = await opened();
    h.controller.end();
    h.setLookup(async () => false);

    await h.controller.open(parent, settings);
    expect(h.forks()).toEqual(["side-1", "side-2"]);
    expect(h.stored.get(parentKey)?.sideChatThreadId).toBe("side-2");
  });

  it("waits for the microphone when another screen is dictating", async () => {
    const h = await opened();
    h.deliverAll();
    h.holdMicElsewhere(true);
    expect(h.view().micBusyElsewhere).toBe(true);

    h.controller.tap();
    expect(h.voiceStarts()).toBe(0);

    h.setCompanion("side-1", reply("c1"));
    expect(h.reads).toHaveLength(0);
    expect(h.view().session?.lastSpokenMessageId).toBe(null);

    h.holdMicElsewhere(false);
    expect(h.reads.map((read) => read.id)).toEqual([readId("c1")]);
  });

  it("shows when the voice chat needs the user or stopped with an error", async () => {
    const h = await opened();
    h.deliverAll();
    h.setCompanion("side-1", { status: "working", latestReply: null });
    expect(h.view().status).toBe("thinking");

    h.setCompanion("side-1", { status: "needs-input", latestReply: null });
    expect(h.view().companionStatus).toBe("needs-input");
    expect(h.view().sideChatRef).toEqual({ environmentId, threadId: "side-1" });
    expect(h.view().status).toBe("idle");

    h.setCompanion("side-1", { status: "error", latestReply: null, latestRunId: "run-err" });
    expect(h.view().companionStatus).toBe("error");
    expect(h.view().status).toBe("idle");
  });

  it("ignores a send started before reset when it resolves after the replacement chat opens", async () => {
    const h = await answered();
    h.controller.tap();
    const releaseSend = h.holdNextSend();
    h.finishTranscript("old chat message");

    await h.controller.reset();
    expect(h.view().session?.link).toEqual({ status: "ready", sideChatThreadId: "side-2" });
    const outgoingBefore = h.view().session?.outgoing.length ?? 0;

    releaseSend();
    await h.settled();
    expect(h.view().session?.outgoing).toHaveLength(outgoingBefore);
  });

  it("defers speech when another composer claims the microphone during preparation", async () => {
    const h = await opened();
    h.deliverAll();
    const release = h.holdNextRead();
    h.failNextRead();
    h.setCompanion("side-1", reply("c1"));
    h.holdMicElsewhere(true);
    release();
    await h.settled();

    expect(h.view().error).toBeNull();
    expect(h.view().session?.lastSpokenMessageId).toBeNull();

    h.holdMicElsewhere(false);
    await h.settled();
    expect(h.reads.map((read) => read.id)).toEqual([readId("c1"), readId("c1")]);
    expect(h.view().status).toBe("speaking");
  });

  it("catches a rejected second briefing even while the first run is still working", async () => {
    const h = await opened();
    h.deliverAll();
    h.setCompanion("side-1", { status: "working", latestReply: null, latestRunId: "run-1" });
    await h.settled();
    expect(h.stored.get(parentKey)?.briefed).toEqual({ replyId: "m1", requestId: null });

    h.setParent(asking("q1", "First.", "m1"));
    await h.settled();
    const second = h.sent.at(-1)!;
    h.reject(second.id, "The thread is busy.");
    await h.settled();

    expect(h.view().status).toBe("error");
    expect(h.view().error).toBe("The thread is busy.");
    expect(h.stored.get(parentKey)?.briefed).toEqual({ replyId: "m1", requestId: null });
  });

  it("replays automatically when another composer pauses playback during activation", async () => {
    const h = await opened();
    h.deliverAll();
    const release = h.holdNextRead();
    h.pauseNextRead();
    h.setCompanion("side-1", reply("c1"));
    h.holdMicElsewhere(true);
    release();
    await h.settled();

    expect(h.view().session?.lastSpokenMessageId).toBeNull();
    expect(h.view().status).toBe("ready");

    h.holdMicElsewhere(false);
    await h.settled();
    expect(h.reads.map((read) => read.id)).toEqual([readId("c1"), readId("c1")]);
    expect(h.view().status).toBe("speaking");
  });

  it("forks a voice companion and warms the reply voice while it starts", async () => {
    const h = harness();
    h.setParent(idleParent("First."));
    await h.controller.open(parent, { ...settings, voiceCompanion: true });
    expect(h.forkOptions()).toEqual([true]);
    expect(h.warmed).toEqual([
      expect.objectContaining({ provider: "system", backgroundPlayback: true }),
    ]);

    h.deliverAll();
    h.setCompanion("side-1", reply("c1"));
    await h.settled();
    h.controller.tap();
    h.finishTranscript("ship it");
    await h.settled();
    expect(h.events).toEqual(["open", "linked", "sent:briefing", "reply", "speaking", "sent:user"]);
  });

  it("says a blocker cue once, apart from the reply that Replay speaks", async () => {
    const h = await answered();
    h.finishReading();
    h.setCompanion("side-1", { status: "needs-input", latestReply: { id: "c1", text: "Done." } });
    h.setParent(idleParent("First."));

    expect(h.cues()).toEqual([
      expect.objectContaining({
        text: "cue:companion-needs-you",
        settings: expect.objectContaining({ provider: "system", backgroundPlayback: true }),
      }),
    ]);
    expect(h.view().status).toBe("ready");

    h.controller.replay();
    expect(h.reads.at(-1)).toMatchObject({ id: readId("c1"), text: "Done." });
    expect(h.cues()).toHaveLength(1);
  });

  it("holds a cue while the user records and says it once they stop", async () => {
    const h = await answered();
    h.finishReading();
    h.controller.tap();
    h.setCompanion("side-1", { status: "needs-input", latestReply: { id: "c1", text: "Done." } });
    expect(h.cues()).toEqual([]);

    h.controller.cancelRecording();
    expect(h.cues().map((cue) => cue.text)).toEqual(["cue:companion-needs-you"]);
  });

  it("says the snag cue once, even when its voice fails", async () => {
    const h = await opened();
    h.failNextRead();
    h.reject(h.sent[0]!.id, "Too long.");
    await h.settled();
    h.setParent(idleParent("First."));

    expect(h.cues().map((cue) => cue.text)).toEqual(["cue:snag"]);
    expect(h.view()).toMatchObject({ status: "error", error: "Too long." });
    expect(h.events).toContain("error");
  });

  it("stops a cue when the user taps", async () => {
    const h = await opened();
    h.reject(h.sent[0]!.id, "Too long.");
    expect(h.cues()).toHaveLength(1);
    const stopsBefore = h.stops();
    h.controller.tap();
    expect(h.stops()).toBe(stopsBefore + 1);
  });

  it("checks voiceCompanion lineage when reusing a saved chat and forks fresh when legacy", async () => {
    const h = harness();
    h.stored.set(parentKey, {
      sideChatThreadId: ThreadId.make("legacy-side"),
      briefed: { replyId: "p1", requestId: null },
    });
    h.setParent(idleParent("First."));
    h.setLookup(async () => false);
    await h.controller.open(parent, { ...settings, voiceCompanion: true });

    expect(h.lookupCalls).toEqual([
      { threadId: ThreadId.make("legacy-side"), voiceCompanion: true },
    ]);
    expect(h.forkOptions()).toEqual([true]);
    expect(h.view().sideChatRef?.threadId).toBe(ThreadId.make("side-1"));
  });

  it("clears a spoken cue paused by another dictation and re-announces once the mic is free", async () => {
    const h = await answered();
    h.finishReading();
    h.setCompanion("side-1", { status: "needs-input", latestReply: { id: "c1", text: "Done." } });
    h.setParent(idleParent("First."));
    expect(h.cues()).toHaveLength(1);

    const stopsBefore = h.stops();
    h.pauseReading();
    h.holdMicElsewhere(true);
    expect(h.stops()).toBe(stopsBefore + 1);

    h.holdMicElsewhere(false);
    expect(h.cues()).toHaveLength(2);
  });
});
