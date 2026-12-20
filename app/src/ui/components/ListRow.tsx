import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { colors, type ThemeColors } from "../theme";
import { isHovered } from "./interaction";

/** Text on the right of a row, for example the balance of an account. spoken replaces text for screen readers. */
export type ListRowDetail = { text: string; color?: string; spoken?: string };

type Props = {
  title: string;
  icon?: ReactNode;
  detail?: ListRowDetail;
  onPress?: () => void;
  onLongPress?: () => void;
  testID?: string;
  theme?: ThemeColors;
};

/** A row with an icon and a title, as in the Categories and Accounts lists. */
export function ListRow({ title, icon, detail, onPress, onLongPress, testID, theme = colors.light }: Props) {
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      // Web screen readers ignore aria-valuetext on a button, so the web puts the detail in the label.
      accessibilityLabel={detail && Platform.OS === "web" ? `${title}, ${detail.spoken ?? detail.text}` : title}
      accessibilityValue={detail ? { text: detail.spoken ?? detail.text } : undefined}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={!onPress}
      testID={testID}
      style={(state) => [
        styles.row,
        {
          backgroundColor: onPress && state.pressed ? theme.line : onPress && isHovered(state) ? theme.hover : theme.row,
          borderBottomColor: theme.line,
        },
      ]}
    >
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      <Text allowFontScaling style={[styles.title, { color: theme.ink }]}>
        {title}
      </Text>
      {detail ? (
        <Text allowFontScaling style={[styles.detail, { color: detail.color ?? theme.ink }]}>
          {detail.text}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  icon: {
    marginRight: 14,
  },
  title: {
    flex: 1,
    fontSize: 20,
  },
  detail: {
    fontSize: 17,
    marginLeft: 12,
    fontVariant: ["tabular-nums"],
  },
});
