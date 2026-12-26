import { useAtomValue } from "@effect/atom-react";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { DEFAULT_THREAD_SWIPES } from "@t3tools/client-runtime/state/thread-list";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";
import { homeThreadGroupHeadingLookups, type HomeProjectScope } from "../home/homeThreadList";

const EMPTY_LAYOUT = {};

/** The thread list card layout saved on this device, resolved against mobile's defaults. */
export function useThreadRowLayout() {
  const stored = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadRowLayout ?? EMPTY_LAYOUT)
      : EMPTY_LAYOUT,
  );
  // The thread list does not track terminals, so the item never takes a line here.
  return useMemo(
    () =>
      withoutSidebarRowItem(
        resolveSidebarRowLayout(stored, MOBILE_DEFAULT_STORED_LAYOUT),
        "terminals",
      ),
    [stored],
  );
}

export function useThreadSwipes() {
  return useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadSwipes ?? DEFAULT_THREAD_SWIPES)
      : DEFAULT_THREAD_SWIPES,
  );
}

/** What group headings read their project icons from, or null while the icons are off. */
export function useThreadGroupHeadingLookups(
  scopes: ReadonlyArray<HomeProjectScope>,
  projectByKey: ReadonlyMap<string, EnvironmentProject>,
  projectIconFallbacksByKey: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>,
) {
  const shown = useAtomValue(
    mobilePreferencesAtom,
    (preferences) =>
      !AsyncResult.isSuccess(preferences) || preferences.value.threadGroupProjectIcons !== false,
  );
  return useMemo(
    () =>
      shown ? homeThreadGroupHeadingLookups(scopes, projectByKey, projectIconFallbacksByKey) : null,
    [shown, scopes, projectByKey, projectIconFallbacksByKey],
  );
}
