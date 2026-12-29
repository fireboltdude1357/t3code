import { memo, useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { act, render } from "../../../test/render";
import { noteWindowFocus } from "../../lib/windowFocusOrder";
import { type ThreadPopout, useThreadPopoutStore } from "../../threadPopoutStore";
import {
  dropThreadContext,
  THREAD_CONTEXT_DROP_EVENT,
  threadContextDropTargetProps,
  useThreadContextDrop,
} from "./threadContextDrag";

const ENVIRONMENT_ID = "environment-local" as EnvironmentId;

// ChatComposer is memoized and reused across thread navigation; each render's
// drop callback must write into the draft of the thread it last rendered.
const ComposerDropTarget = memo(function ComposerDropTarget({
  draftKey,
  drafts,
}: {
  draftKey: string;
  drafts: Map<string, Array<ThreadId>>;
}) {
  const targetRef = useRef<HTMLDivElement | null>(null);
  useThreadContextDrop(targetRef, ENVIRONMENT_ID, draftKey, (refs, isActive) => {
    if (!isActive()) return;
    drafts.get(draftKey)?.push(...refs.map((ref) => ref.threadId));
  });
  return <div data-drop-target ref={targetRef} />;
});

describe("useThreadContextDrop", () => {
  it("drops into the last rendered thread's draft when the memoized target is reused", async () => {
    const drafts = new Map<string, Array<ThreadId>>([
      ["thread-a", []],
      ["thread-b", []],
    ]);

    await using screen = await render(<ComposerDropTarget draftKey="thread-a" drafts={drafts} />);
    await screen.rerender(<ComposerDropTarget draftKey="thread-b" drafts={drafts} />);

    const dropped: ScopedThreadRef = {
      environmentId: ENVIRONMENT_ID,
      threadId: "thread-dropped" as ThreadId,
    };
    const target = screen.container.querySelector("[data-drop-target]");
    expect(target).not.toBeNull();
    await act(() => {
      target!.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: [dropped] }));
    });

    expect(drafts.get("thread-b")).toEqual(["thread-dropped"]);
    expect(drafts.get("thread-a")).toEqual([]);
  });
});

describe("dropThreadContext", () => {
  it("drops into the window under a pointer that left the one it started in", () => {
    const frame = document.createElement("iframe");
    frame.style.cssText = "width: 400px; height: 300px";
    document.body.append(frame);
    const child = frame.contentDocument!;
    const target = child.createElement("div");
    target.style.cssText = "position: fixed; left: 200px; top: 100px; width: 50px; height: 50px";
    for (const [name, value] of Object.entries(threadContextDropTargetProps())) {
      target.setAttribute(name, value);
    }
    child.body.append(target);
    let drops = 0;
    target.addEventListener(THREAD_CONTEXT_DROP_EVENT, () => (drops += 1));

    let hidden = false;
    let positionsKnown = true;
    vi.stubGlobal("desktopBridge", {
      getWindowZoomFactor: () => 2,
      getWindowPositionsKnown: () => positionsKnown,
    });
    // A sidebar window with a 30px title bar, left of a chat window without one. Both at 200% zoom.
    const from = {
      screenX: 5000,
      screenY: 1000,
      outerWidth: 400,
      outerHeight: 630,
      innerWidth: 200,
      innerHeight: 300,
      document,
    } as unknown as Window;
    const chat = {
      screenX: 5500,
      screenY: 1000,
      outerWidth: 800,
      outerHeight: 600,
      innerWidth: 400,
      innerHeight: 300,
      document: child,
    };
    const popout = { isHidden: () => hidden, window: chat } as unknown as ThreadPopout;
    useThreadPopoutStore.setState({ popouts: [popout] });
    try {
      const thread = { environmentId: ENVIRONMENT_ID, threadId: "dragged" as ThreadId };
      const over = { x: (500 + 201 * 2) / 2, y: (101 * 2 - 30) / 2 };
      expect(dropThreadContext(from, over, [thread])).toBe(true);
      expect(dropThreadContext(from, { ...over, y: over.y - 2 }, [thread])).toBe(false);
      // The source's own title bar, with the composer behind it.
      Object.assign(chat, { screenX: 4790, screenY: 780 });
      expect(dropThreadContext(from, { x: 100, y: -10 }, [thread])).toBe(false);
      Object.assign(chat, { screenX: 5500, screenY: 1000 });
      // Another chat over the same spot, with no composer there, blocks it only while in front.
      const cover = { ...chat, document } as unknown as Window;
      useThreadPopoutStore.setState({
        popouts: [popout, { isHidden: () => false, window: cover } as unknown as ThreadPopout],
      });
      noteWindowFocus(cover);
      expect(dropThreadContext(from, over, [thread])).toBe(false);
      noteWindowFocus(chat as unknown as Window);
      expect(dropThreadContext(from, over, [thread])).toBe(true);
      useThreadPopoutStore.setState({ popouts: [popout] });
      hidden = true;
      expect(dropThreadContext(from, over, [thread])).toBe(false);
      hidden = false;
      positionsKnown = false;
      expect(dropThreadContext(from, over, [thread])).toBe(false);
      expect(drops).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      useThreadPopoutStore.setState({ popouts: [] });
      frame.remove();
    }
  });
});
