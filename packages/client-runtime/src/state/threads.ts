import type {
  EnvironmentId as EnvironmentIdType,
  ThreadId as ThreadIdType,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { parseThreadKey, threadKey } from "./entities.ts";
import * as EnvironmentThreads from "./environmentThreads.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "./threadState.ts";

export function createEnvironmentThreadStateAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentThreads.EnvironmentThreads | R, E>,
  {
    threadShellAtom,
  }: {
    /** The environment shell's entry for a thread, or null while it is not listed. */
    readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  },
) {
  const makeFamily = (label: string, options?: { readonly background: boolean }) =>
    Atom.family((key: string) => {
      const ref = parseThreadKey(key);
      return runtime
        .atom(
          (get) =>
            Stream.unwrap(
              Effect.map(EnvironmentThreads.EnvironmentThreads, (threads) =>
                threads.changes(ref, {
                  ...options,
                  // Release the shell subscription when the wait ends, before the atom is disposed.
                  shellEntry: AtomRegistry.toStream(get.registry, threadShellAtom(ref)),
                }),
              ),
            ),
          { initialValue: EMPTY_ENVIRONMENT_THREAD_STATE },
        )
        .pipe(Atom.setIdleTTL(0), Atom.withLabel(`${label}:${key}`));
    });
  const family = makeFamily("environment-thread-state");
  const backgroundFamily = makeFamily("environment-thread-background-state", { background: true });

  return {
    stateAtom: (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
      family(threadKey({ environmentId, threadId })),
    /** The same state for a reader that shows it to nobody, such as a keep-alive. */
    backgroundStateAtom: (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
      backgroundFamily(threadKey({ environmentId, threadId })),
  };
}

export { threadErrorText } from "./environmentThreads.ts";
export * as EnvironmentThreads from "./environmentThreads.ts";
export * as ThreadCommandQueue from "./threadCommandQueue.ts";
export * as ThreadShellUpdates from "./threadShellUpdates.ts";
export * from "./archivedThreads.ts";
export * from "./checkpointDiff.ts";
export * as BoundedThreadSnapshotLoader from "./boundedThreadSnapshotHttp.ts";
export * as ThreadHistoryController from "./threadHistoryController.ts";
export type { ThreadHistoryLoadEarlierResult } from "./threadHistoryController.ts";
export * from "./threadHistoryAutoLoad.ts";
export * from "./threadHistoryMerge.ts";
export * from "./threadSnapshotHttp.ts";
export * from "./composerPathSearch.ts";
export * from "./threadCommands.ts";
export * from "./threadFeedback.ts";
export * from "./threadDetail.ts";
export * from "./threadFamilies.ts";
export * from "./olderSettledThreads.ts";
export * from "./threadShell.ts";
export * from "./threadState.ts";
export * from "./threadTagFilter.ts";
export * from "./idleThreadPages.ts";
