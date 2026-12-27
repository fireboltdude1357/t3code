import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import Animated, { FadeInDown, FadeOut } from "react-native-reanimated";

import { ComposerSurface } from "../../components/ComposerSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadVoice } from "./threadVoiceRuntime";
import { useThreadVoiceLabels } from "./ThreadVoiceSheet";

const BAR_SHAPE = { borderRadius: 22, borderCurve: "circular", overflow: "hidden" } as const;

/** Voice Mode minimized: which thread it follows and what it is doing, a way back, and End. */
export function ThreadVoiceMiniBar() {
  const gt = useGT();
  const labels = useThreadVoiceLabels();
  const navigation = useNavigation();
  const { controller, view } = useThreadVoice();
  const session = view.session;
  if (session === null) return null;
  return (
    <Animated.View
      className="shrink-0 px-3 pb-2"
      entering={FadeInDown.duration(180)}
      exiting={FadeOut.duration(120)}
    >
      <ComposerSurface animateLayout={false} style={BAR_SHAPE}>
        <View className="h-[44px] flex-row items-center">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Open Voice Mode`}
            className="h-[44px] min-w-0 flex-1 flex-row items-center gap-2 pl-4 active:opacity-70"
            onPress={() => navigation.navigate("ThreadVoice", session.parent)}
          >
            <SymbolView
              name="waveform"
              size={15}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
            <Text
              className="min-w-0 shrink font-t3-medium text-sm text-foreground"
              numberOfLines={1}
            >
              {view.parentTitle ?? gt`Voice Mode`}
            </Text>
            <Text className="shrink-0 text-sm text-foreground-secondary" numberOfLines={1}>
              {labels.status(view.status)}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`End Voice Mode`}
            className="h-[44px] flex-row items-center gap-1 px-4 active:opacity-70"
            onPress={controller.end}
          >
            <SymbolView
              name="stop.fill"
              size={12}
              tintColorClassName="accent-danger-foreground"
              type="monochrome"
            />
            <Text className="font-t3-medium text-sm text-danger-foreground">{gt({
              context: "verb, ends Voice Mode",
            })`End`}</Text>
          </Pressable>
        </View>
      </ComposerSurface>
    </Animated.View>
  );
}
