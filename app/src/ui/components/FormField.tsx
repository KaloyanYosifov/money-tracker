import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { SheetIconName } from "../icons/sheetIcons";
import type { ThemeColors } from "../theme";
import { IconTile } from "./Sheet";

type Props = {
  label: string;
  icon?: SheetIconName;
  /** A muted line below the value. */
  hint?: string;
  error?: string;
  errorTestID?: string;
  /** Puts the control below the label, for a control that needs the full width. */
  stacked?: boolean;
  theme: ThemeColors;
  children: ReactNode;
};

/** A row of a form: the icon and the label on the left, the control on the right. */
export function FormField({ label, icon, hint, error, errorTestID, stacked = false, theme, children }: Props) {
  return (
    <View style={[styles.field, { borderBottomColor: theme.line }]}>
      <View style={styles.line}>
        {icon ? <IconTile icon={icon} theme={theme} /> : null}
        <Text allowFontScaling style={[styles.label, { color: theme.ink }]}>
          {label}
        </Text>
        {stacked ? null : <View style={styles.value}>{children}</View>}
      </View>
      {stacked ? <View style={styles.stacked}>{children}</View> : null}
      {hint && !error ? (
        <Text allowFontScaling style={[styles.below, { color: theme.accent }]}>
          {hint}
        </Text>
      ) : null}
      {error ? (
        <Text allowFontScaling testID={errorTestID} style={[styles.below, { color: theme.listRed }]}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    justifyContent: "center",
    minHeight: 52,
    paddingVertical: 9,
    paddingLeft: 12,
    paddingRight: 14,
    borderBottomWidth: 1,
  },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 32,
  },
  label: {
    flexShrink: 1,
    maxWidth: "60%",
    fontSize: 15,
  },
  value: {
    flex: 1,
    minWidth: 90,
  },
  stacked: {
    paddingTop: 8,
    paddingBottom: 4,
  },
  below: {
    fontSize: 12,
    textAlign: "right",
    marginTop: 4,
  },
});
