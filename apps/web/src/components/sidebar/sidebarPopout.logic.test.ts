import { describe, expect, it } from "vite-plus/test";

import { shouldForwardPopoutKey, sidebarPopoutFeatures } from "./sidebarPopout.logic";

describe("sidebarPopoutFeatures", () => {
  it("opens a tall narrow window the first time", () => {
    expect(sidebarPopoutFeatures(null)).toBe("popup,width=360,height=900");
  });

  it("reopens where the popout last was", () => {
    expect(sidebarPopoutFeatures({ x: 1920.4, y: -12, width: 420.6, height: 1800 })).toBe(
      "popup,width=421,height=1800,left=1920,top=-12",
    );
  });

  it("never reopens smaller than a usable sidebar", () => {
    expect(sidebarPopoutFeatures({ x: 0, y: 0, width: 10, height: 10 })).toBe(
      "popup,width=240,height=320,left=0,top=0",
    );
  });
});

describe("shouldForwardPopoutKey", () => {
  const keydown = {
    type: "keydown",
    key: "k",
    defaultPrevented: false,
    isComposing: false,
    ctrlKey: false,
    metaKey: true,
    altKey: false,
    targetIsEditable: false,
  };

  it("forwards modified shortcuts and function keys nothing in the popout handled", () => {
    expect(shouldForwardPopoutKey(keydown)).toBe(true);
    expect(shouldForwardPopoutKey({ ...keydown, metaKey: false, key: "F6" })).toBe(true);
  });

  it("keeps typing, handled keys and field edits in the popout", () => {
    expect(shouldForwardPopoutKey({ ...keydown, metaKey: false })).toBe(false);
    expect(shouldForwardPopoutKey({ ...keydown, defaultPrevented: true })).toBe(false);
    expect(shouldForwardPopoutKey({ ...keydown, isComposing: true })).toBe(false);
    expect(shouldForwardPopoutKey({ ...keydown, targetIsEditable: true })).toBe(false);
  });

  it("forwards modifier releases so held-modifier hints clear", () => {
    expect(shouldForwardPopoutKey({ ...keydown, type: "keyup", key: "Meta", metaKey: false })).toBe(
      true,
    );
    expect(shouldForwardPopoutKey({ ...keydown, type: "keyup" })).toBe(false);
  });
});
