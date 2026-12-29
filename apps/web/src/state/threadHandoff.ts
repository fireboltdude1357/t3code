import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import type { ListedCaptain } from "@t3tools/client-runtime/state/captain";
import { createThreadHandoffEnvironmentAtoms } from "@t3tools/client-runtime/state/peerLinks";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { createThreadDialog } from "../components/chat/threadOverlayRetention";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";

export const threadHandoffEnvironment = createThreadHandoffEnvironmentAtoms(connectionAtomRuntime);

/** Whether `environmentId` offers links and this client may move its threads over one. */
export const canMoveThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      offersLinkedEnvironments(
        get(environmentPresentations.serverConfigsAtom).get(environmentId),
      ) && get(threadHandoffEnvironment.start.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`thread-handoff:available:${environmentId}`)),
);

export function readCanMoveThreads(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canMoveThreadsAtom(environmentId));
}

/** With a captain, the move goes to its machine and the thread joins it there. */
export const threadHandoffDialog = createThreadDialog<ListedCaptain>(
  "thread-handoff:dialog-thread",
);
export const openThreadHandoffDialog = threadHandoffDialog.open;

/** Failed moves this client closed, hidden until the environment clears them. */
export const dismissedThreadHandoffsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-handoff:dismissed"),
);
