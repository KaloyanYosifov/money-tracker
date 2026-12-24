import { StyleSheet, Text } from "react-native";

import { colors, type ThemeColors } from "../theme";

export type BadgeTone = "neutral" | "success" | "warning" | "danger";

/** A small outlined label, for example a currency or the state of a rule. */
export function Badge({ label, tone = "neutral", theme = colors.light }: { label: string; tone?: BadgeTone; theme?: ThemeColors }) {
  const color = { neutral: theme.accent, success: theme.listGreen, warning: theme.warning, danger: theme.listRed }[tone];
  return (
    <Text
      allowFontScaling
      numberOfLines={1}
      style={[styles.badge, { color, borderColor: color }, tone === "warning" && { backgroundColor: theme.carryOver }]}
    >
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexShrink: 0,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.5,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    overflow: "hidden",
  },
});
