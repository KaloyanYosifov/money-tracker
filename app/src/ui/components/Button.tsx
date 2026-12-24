import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from "react-native";

import { colors, type ThemeColors } from "../theme";
import { isHovered } from "./interaction";
import { useInSheet } from "./sheetContext";

export type ButtonVariant = "primary" | "secondary" | "text" | "danger" | "dangerSoft" | "dangerText";

type Props = {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  /** The spoken name when it differs from the label. */
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  theme?: ThemeColors;
};

function look(variant: ButtonVariant, theme: ThemeColors): { text: string; background?: string; border?: string } {
  switch (variant) {
    case "primary":
      return { text: theme.paper, background: theme.accent };
    case "secondary":
      return { text: theme.accent, border: theme.accent };
    case "text":
      return { text: theme.accent };
    case "danger":
      return { text: theme.listRed, border: theme.listRed };
    case "dangerSoft":
      return { text: theme.listRed, background: `${theme.listRed}1f` };
    case "dangerText":
      return { text: theme.listRed };
  }
}

/** The text button of the app. In a sheet its corners are rounder. */
export function Button({
  label,
  onPress,
  variant = "secondary",
  disabled = false,
  accessibilityLabel = label,
  testID,
  style,
  theme = colors.light,
}: Props) {
  const inSheet = useInSheet();
  const { text, background, border } = look(variant, theme);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      style={(state) => {
        const active = !disabled && (isHovered(state) || state.pressed);
        return [
          styles.button,
          inSheet && styles.inSheet,
          { backgroundColor: background ?? (active ? theme.fill : "transparent"), borderColor: border ?? "transparent" },
          active && background !== undefined && { opacity: state.pressed ? 0.75 : 0.9 },
          disabled && styles.disabled,
          style,
        ];
      }}
    >
      <Text allowFontScaling style={[styles.label, { color: text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderWidth: 1.5,
    borderRadius: 4,
  },
  inSheet: {
    borderRadius: 12,
  },
  disabled: {
    opacity: 0.45,
  },
  label: {
    fontSize: 15,
    fontWeight: "600",
    textAlign: "center",
  },
});
