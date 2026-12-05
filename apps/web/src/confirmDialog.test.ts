import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  completeConfirmDialogClose,
  readConfirmDialogState,
  requestConfirmDialog,
  resetConfirmDialogForTests,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "./confirmDialog";

const focusedPopoutRoot = vi.hoisted(() => ({ current: null as HTMLElement | null }));
vi.mock("./components/sidebar/sidebarPopoutState", () => ({
  focusedSidebarPopoutRoot: () => focusedPopoutRoot.current,
}));

const mountHost = () => subscribeConfirmDialogHost(() => {});

function requireConfirmation(confirmation: Promise<boolean> | undefined): Promise<boolean> {
  if (!confirmation) {
    throw new Error("Expected a registered confirmation host.");
  }
  return confirmation;
}

describe("confirm dialog coordinator", () => {
  beforeEach(() => {
    resetConfirmDialogForTests();
  });

  it("serializes concurrent confirmations", async () => {
    const unregister = mountHost();
    const first = requireConfirmation(
      requestConfirmDialog("Delete the project?", { initialFocus: "confirm" }),
    );
    const second = requireConfirmation(requestConfirmDialog("Delete the worktree too?"));

    respondToConfirmDialog(false);
    await expect(first).resolves.toBe(false);
    expect(readConfirmDialogState()).toEqual({
      status: "closing",
      message: "Delete the project?",
      variant: "default",
      initialFocus: "confirm",
      container: null,
    });

    completeConfirmDialogClose();
    expect(readConfirmDialogState()).toEqual({
      status: "confirming",
      message: "Delete the worktree too?",
      variant: "default",
      container: null,
    });

    respondToConfirmDialog(true);
    await expect(second).resolves.toBe(true);
    completeConfirmDialogClose();
    expect(readConfirmDialogState()).toEqual({ status: "idle" });
    unregister();
  });

  it("opens over the popped-out sidebar that asked, even after focus moves", () => {
    const unregister = mountHost();
    const popoutRoot = { id: "popout-root" } as HTMLElement;
    focusedPopoutRoot.current = popoutRoot;
    void requestConfirmDialog("Delete the thread?");
    focusedPopoutRoot.current = null;

    expect(readConfirmDialogState()).toMatchObject({ status: "confirming", container: popoutRoot });
    unregister();
  });
});
