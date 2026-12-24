import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { colors, type ThemeColors } from "../theme";

type Props = {
  title?: string;
  children?: ReactNode;
  theme?: ThemeColors;
};

/** A tinted section header with its rows, as in Settings. A sheet uses SheetBox. */
export function GroupedSection({ title, children, theme = colors.light }: Props) {
  return (
    <View style={styles.section}>
      {title ? (
        <Text
          allowFontScaling
          accessibilityRole="header"
          style={[styles.header, { backgroundColor: theme.groupHeader, borderColor: theme.line, color: theme.ink }]}
        >
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: 16,
  },
  header: {
    fontSize: 13,
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
});
