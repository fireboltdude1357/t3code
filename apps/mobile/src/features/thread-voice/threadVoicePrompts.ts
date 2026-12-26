import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import type {
  ParentVoicePending,
  ParentVoiceSnapshot,
  ParentVoiceStatus,
  ParentVoiceUpdate,
} from "./threadVoiceModel";

export const VOICE_PROMPT_REPLY_LIMIT = 4_000;
const ANSWER_NOW =
  "Answer immediately from this message in one turn. Do not read files, skills, or style guides (including unslop) before replying.";
const TOOL_USE =
  "Call a tool only to act on the main thread (t3_thread_send, t3_pending_request) or when the user asks a detail not in this message (t3_thread_read).";
const SPOKEN_REMINDER = `Reply in 2 to 4 short spoken sentences, TL;DR first. ${ANSWER_NOW} ${TOOL_USE}`;

const STATUS_TEXT: Record<ParentVoiceStatus, string> = {
  running: "still working",
  "needs-input": "waiting for the user",
  idle: "idle",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt, sent to the model
  error: "stopped with an error",
};

/** Keeps the opening and the end of a long reply, where agents put their summary. */
export function trimForVoicePrompt(text: string, limit = VOICE_PROMPT_REPLY_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const marker = "\n[…]\n";
  const headLength = Math.floor((limit - marker.length) / 4);
  const tailLength = limit - marker.length - headLength;
  const head = trimmed.slice(0, headLength);
  const tail = trimmed.slice(trimmed.length - tailLength);
  // Never cut a surrogate pair in half.
  const safeHead = /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
  const safeTail = /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail;
  return `${safeHead}${marker}${safeTail}`;
}

function companionRules(parentThreadId: ThreadId): string {
  return [
    `You are the hands-free voice companion for the main thread ${parentThreadId}. The user is driving and hears your replies through text-to-speech, so they cannot read the screen.`,
    "",
    "Rules:",
    `- ${ANSWER_NOW}`,
    "- Speak in 2 to 4 short, natural sentences. Put the TL;DR first.",
    '- Plain spoken words only: no markdown, backticks, code blocks, URLs, bullet lists, or "TL;DR:" prefix.',
    `- ${TOOL_USE}`,
    `- The main thread ID is ${parentThreadId}. Use t3_thread_read on ${parentThreadId} only when the user asks for a detail these messages do not give.`,
    `- When the user asks you to tell the main thread something, steer it, or answer its pending question, use t3_thread_send or t3_pending_request on ${parentThreadId}. Send right away when the user clearly says to send it; ask one short confirming question only when the request is ambiguous or destructive.`,
    "- Never edit files or redo the main thread's task yourself.",
  ].join("\n");
}

function describePending(pending: ParentVoicePending): string {
  if (pending.kind === "approval") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt, sent to the model
    return `The main thread is waiting for approval (request ${pending.requestId}): ${pending.summary}`;
  }
  const questions = pending.questions.map((question) =>
    question.options.length === 0
      ? `- ${question.question}`
      : `- ${question.question} Options: ${question.options.join("; ")}.`,
  );
  return [`The main thread is asking the user (request ${pending.requestId}):`, ...questions].join(
    "\n",
  );
}

function statusLine(snapshot: ParentVoiceSnapshot): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt, sent to the model
  return `Main thread "${snapshot.title}" is ${STATUS_TEXT[snapshot.status]}.`;
}

function describeParent(snapshot: ParentVoiceSnapshot): string {
  return snapshot.pending
    ? `${statusLine(snapshot)}\n${describePending(snapshot.pending)}`
    : statusLine(snapshot);
}

function replySection(text: string): string {
  return ["Main thread's latest reply:", "<reply>", trimForVoicePrompt(text), "</reply>"].join(
    "\n",
  );
}

export function buildVoiceBriefingPrompt(input: {
  readonly parentThreadId: ThreadId;
  readonly snapshot: ParentVoiceSnapshot | null;
}): string {
  const { snapshot } = input;
  const parent =
    snapshot === null
      ? [`Read the main thread with t3_thread_read on ${input.parentThreadId} to catch up.`]
      : [
          describeParent(snapshot),
          ...(snapshot.latestReply ? ["", replySection(snapshot.latestReply.text)] : []),
        ];
  return [
    companionRules(input.parentThreadId),
    "",
    ...parent,
    "",
    "Voice Mode just started. Give the user a spoken TL;DR of where the main thread stands and anything it needs from them.",
  ].join("\n");
}

export function buildVoiceFollowUpPrompt(input: {
  readonly transcript: string;
  readonly snapshot: ParentVoiceSnapshot | null;
}): string {
  return [
    `The user said: "${input.transcript.trim()}"`,
    ...(input.snapshot ? ["", describeParent(input.snapshot)] : []),
    "",
    SPOKEN_REMINDER,
  ].join("\n");
}

export function buildVoiceParentUpdatePrompt(input: {
  readonly update: ParentVoiceUpdate;
  readonly snapshot: ParentVoiceSnapshot | null;
}): string {
  const { update } = input;
  const body =
    update.kind === "reply"
      ? ["The main thread finished a turn.", "", replySection(update.reply.text)]
      : [describePending(update.pending)];
  return [
    "Automatic update, not from the user.",
    ...body,
    ...(input.snapshot ? ["", statusLine(input.snapshot)] : []),
    "",
    `Tell the user what changed and anything it needs from them. ${SPOKEN_REMINDER}`,
  ].join("\n");
}
