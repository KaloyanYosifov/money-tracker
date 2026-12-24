import { StyleSheet, Text, View } from "react-native";

import { colors, type ThemeColors } from "../theme";
import { Button } from "./Button";

type Props = {
  title: string;
  text?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Replaces the ink of the title and the accent of the text, for example on the chalkboard. */
  color?: string;
  theme?: ThemeColors;
};

/** What a list or a page shows without data: a title, a next step and at most one button. */
export function EmptyState({ title, text, actionLabel, onAction, color, theme = colors.light }: Props) {
  return (
    <View style={styles.empty}>
      <Text allowFontScaling style={[styles.title, { color: color ?? theme.ink }]}>
        {title}
      </Text>
      {text ? (
        <Text allowFontScaling style={[styles.text, { color: color ?? theme.accent }]}>
          {text}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button label={actionLabel} variant="primary" onPress={onAction} style={styles.action} theme={theme} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  empty: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 48,
    paddingHorizontal: 32,
    gap: 8,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
  text: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  action: {
    marginTop: 8,
  },
});
