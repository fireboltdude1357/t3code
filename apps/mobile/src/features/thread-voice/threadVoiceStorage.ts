import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { writeFileAtomically } from "../../lib/atomic-file";

const ThreadVoiceChatRecord = Schema.Struct({
  sideChatThreadId: ThreadId,
  /** The parent reply and request the side chat received, so a reopen skips a repeat TL;DR. */
  briefed: Schema.Struct({
    replyId: Schema.NullOr(Schema.String),
    requestId: Schema.NullOr(Schema.String),
  }),
});
export type ThreadVoiceChatRecord = typeof ThreadVoiceChatRecord.Type;

const ThreadVoiceChats = Schema.Record(Schema.String, ThreadVoiceChatRecord);
type ThreadVoiceChats = typeof ThreadVoiceChats.Type;
const decodeChats = Schema.decodeUnknownSync(Schema.fromJsonString(ThreadVoiceChats));

export type ThreadVoiceStorage = {
  readonly read: (parentKey: string) => Promise<ThreadVoiceChatRecord | null>;
  readonly write: (parentKey: string, record: ThreadVoiceChatRecord | null) => Promise<void>;
};

async function chatsFile() {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, "thread-voice-chats.json");
}

// This process is the file's only writer, so once read, memory matches the file.
let stored: ThreadVoiceChats | undefined;
let settled: Promise<void> = Promise.resolve();

async function load(): Promise<ThreadVoiceChats> {
  if (stored !== undefined) return stored;
  try {
    const file = await chatsFile();
    stored = file.exists ? decodeChats(await file.text()) : {};
  } catch {
    // A lost mapping only costs a new side chat, so an unreadable file starts over.
    stored = {};
  }
  return stored;
}

/** Each parent thread's Voice Mode side chat, so reopening Voice Mode continues the same chat. */
export const threadVoiceStorage: ThreadVoiceStorage = {
  read: async (parentKey) => {
    await settled;
    return (await load())[parentKey] ?? null;
  },
  write: (parentKey, record) => {
    const update = settled.then(async () => {
      const { [parentKey]: _previous, ...rest } = await load();
      const next = record === null ? rest : { ...rest, [parentKey]: record };
      stored = next;
      await writeFileAtomically(await chatsFile(), JSON.stringify(next));
    });
    settled = update.catch(() => undefined);
    return update.catch(() => undefined);
  },
};
