import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, type ThemeColors } from "../theme";
import { isHovered } from "./interaction";
import { useInSheet } from "./sheetContext";

type Option<T extends string> = { value: T; label: string };

type Props<T extends string> = {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  theme?: ThemeColors;
};

/** Tabs in one frame. In a sheet they are soft, use the full width and are not uppercase. */
export function SegmentedControl<T extends string>({ options, value, onChange, theme = colors.light }: Props<T>) {
  const inSheet = useInSheet();
  return (
    <View
      accessibilityRole="tablist"
      style={inSheet ? [styles.soft, { backgroundColor: theme.fill }] : [styles.container, { borderColor: theme.accent }]}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }} aria-selected={selected}
            onPress={() => onChange(option.value)}
            style={(state) => {
              const active = isHovered(state) || state.pressed;
              if (inSheet) return [styles.softItem, selected ? { backgroundColor: theme.raised } : active && { backgroundColor: theme.fill }];
              return [styles.item, selected ? { backgroundColor: theme.accent } : active && { backgroundColor: theme.hover }];
            }}
          >
            {inSheet ? (
              <Text allowFontScaling numberOfLines={1} style={[styles.softLabel, { color: selected ? theme.ink : theme.accent }]}>
                {option.label}
              </Text>
            ) : (
              <Text allowFontScaling style={[styles.label, { color: selected ? theme.paper : theme.accent }]}>
                {option.label.toUpperCase()}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignSelf: "center",
    borderWidth: 1.5,
    borderRadius: 5,
    overflow: "hidden",
  },
  item: {
    paddingVertical: 8,
    paddingHorizontal: 18,
  },
  label: {
    fontSize: 13,
    fontWeight: "500",
    letterSpacing: 1.5,
  },
  soft: {
    flexDirection: "row",
    alignSelf: "stretch",
    gap: 2,
    padding: 3,
    borderRadius: 12,
  },
  softItem: {
    flex: 1,
    minHeight: 38,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
    borderRadius: 9,
  },
  softLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
});
