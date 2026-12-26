import type { ClientSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

// Ids are stored in client settings, so never rename one.
export const THREAD_GROUP_HEADING_ITEMS = [
  { id: "groupIcon", label: msg("Group icon"), defaultVisible: true },
  { id: "projectIcons", label: msg("Project icons"), defaultVisible: true },
  { id: "pullRequests", label: msg("Pull requests"), defaultVisible: true },
  { id: "count", label: msg("Thread count"), defaultVisible: true },
] as const;

type ThreadGroupHeadingItem = (typeof THREAD_GROUP_HEADING_ITEMS)[number];
export type ThreadGroupHeadingItemId = ThreadGroupHeadingItem["id"];
export type ThreadGroupHeadingVisibility = Readonly<Record<ThreadGroupHeadingItemId, boolean>>;

export function resolveThreadGroupHeadingItems(
  stored: ClientSettings["sidebarThreadGroupItems"],
): ThreadGroupHeadingVisibility {
  return Object.fromEntries(
    THREAD_GROUP_HEADING_ITEMS.map((item) => [item.id, stored[item.id] ?? item.defaultVisible]),
  ) as Record<ThreadGroupHeadingItemId, boolean>;
}

/** Stores only choices that differ from the default, so a later default change reaches everyone else. */
export function setThreadGroupHeadingItem(
  stored: ClientSettings["sidebarThreadGroupItems"],
  item: ThreadGroupHeadingItem,
  visible: boolean,
): ClientSettings["sidebarThreadGroupItems"] {
  const { [item.id]: _previous, ...rest } = stored;
  return visible === item.defaultVisible ? rest : { ...rest, [item.id]: visible };
}

export function isDefaultThreadGroupHeadingItems(visibility: ThreadGroupHeadingVisibility) {
  return THREAD_GROUP_HEADING_ITEMS.every((item) => visibility[item.id] === item.defaultVisible);
}
