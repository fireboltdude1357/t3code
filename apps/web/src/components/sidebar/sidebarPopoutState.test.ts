import { describe, expect, it, vi } from "vite-plus/test";

import { markSidebarPopoutContextMenu, sidebarPopoutMenuDocument } from "./sidebarPopoutState";

describe("sidebarPopoutMenuDocument", () => {
  it("keeps a right-click's popout document through later listeners, then forgets it", async () => {
    vi.useFakeTimers();
    try {
      const popoutDocument = {} as Document;
      markSidebarPopoutContextMenu(popoutDocument);
      // Microtasks run between a native event's listeners, before React's handler opens the menu.
      await Promise.resolve();
      expect(sidebarPopoutMenuDocument()).toBe(popoutDocument);

      vi.runAllTimers();
      expect(sidebarPopoutMenuDocument()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
