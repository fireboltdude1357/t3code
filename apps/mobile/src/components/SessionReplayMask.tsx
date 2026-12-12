import type { ReactNode } from "react";
import { View } from "react-native";

/** Hides sensitive children from PostHog session replay while keeping child accessibility intact. */
export function SessionReplayMask(props: { readonly children: ReactNode }) {
  return (
    <View accessibilityLabel="ph-no-capture" importantForAccessibility="no" collapsable={false}>
      {props.children}
    </View>
  );
}
