import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { UserSettings } from "../../generated/schema";
import { CategoryIcon, categoryIcons, type CategoryIconKey } from "../icons/categoryIcons";
import type { ThemeColors } from "../theme";
import { isHovered } from "./interaction";
import { Sheet, SheetBox } from "./Sheet";
import { useInSheet } from "./sheetContext";

export type SelectOption = { id: string; name: string; icon?: string };

type Props = {
  /** The name of the field, and the title of the sheet. */
  label: string;
  options: SelectOption[];
  value: string | null;
  onChange: (id: string) => void;
  /** The style of the category icons in the options. */
  iconStyle?: UserSettings["icon_style"];
  /** Called when the sheet opens and closes, for example to pause the keyboard shortcuts of a form. */
  onOpenChange?: (open: boolean) => void;
  placeholder?: string;
  theme: ThemeColors;
  testID?: string;
  /** The testID of each option is `${optionTestIDPrefix}${option.name}`. */
  optionTestIDPrefix?: string;
};

/** The selected option, or the placeholder. A press opens a sheet with the options. A selected option closes it. */
export function SelectField({
  label,
  options,
  value,
  onChange,
  iconStyle,
  onOpenChange,
  placeholder = "None",
  theme,
  testID,
  optionTestIDPrefix,
}: Props) {
  const [open, setOpen] = useState(false);
  const inSheet = useInSheet();
  const selected = options.find((o) => o.id === value);

  function setOpenState(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }

  const icon = (option: SelectOption, background: string) =>
    option.icon !== undefined && option.icon in categoryIcons ? (
      <CategoryIcon icon={option.icon as CategoryIconKey} variant={iconStyle} color={theme.ink} background={background} />
    ) : null;

  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${selected?.name ?? placeholder}`}
        onPress={() => setOpenState(true)}
        style={(state) => [styles.value, inSheet && styles.valueInSheet, isHovered(state) && { backgroundColor: theme.fill }]}
      >
        {selected ? icon(selected, theme.row) : null}
        <Text
          allowFontScaling
          style={[inSheet ? styles.valueTextInSheet : styles.valueText, { color: selected ? theme.ink : theme.accent }]}
        >
          {selected?.name ?? placeholder}
        </Text>
        <Text allowFontScaling style={[styles.chevron, { color: inSheet ? theme.accent : theme.control }]}>
          ›
        </Text>
      </Pressable>
      <Sheet visible={open} title={label} onClose={() => setOpenState(false)} theme={theme}>
        <SheetBox theme={theme}>
          <View accessibilityRole="radiogroup" accessibilityLabel={label}>
            {options.map((option) => {
              const checked = option.id === value;
              return (
                <Pressable
                  key={option.id}
                  testID={optionTestIDPrefix ? `${optionTestIDPrefix}${option.name}` : undefined}
                  accessibilityRole="radio"
                  accessibilityLabel={option.name}
                  accessibilityState={{ checked }} aria-checked={checked}
                  onPress={() => {
                    onChange(option.id);
                    setOpenState(false);
                  }}
                  style={(state) => [
                    styles.option,
                    { borderBottomColor: theme.line },
                    (isHovered(state) || state.pressed) && { backgroundColor: theme.fill },
                  ]}
                >
                  {icon(option, theme.row)}
                  <Text allowFontScaling style={[styles.optionText, { color: theme.ink }]}>
                    {option.name}
                  </Text>
                  {checked ? (
                    <Text allowFontScaling style={[styles.check, { color: theme.accent }]}>
                      ✓
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </SheetBox>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  value: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 24,
    borderRadius: 4,
  },
  valueInSheet: {
    justifyContent: "flex-end",
    minHeight: 32,
  },
  valueText: {
    flex: 1,
    fontSize: 16,
  },
  valueTextInSheet: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "500",
    textAlign: "right",
  },
  chevron: {
    fontSize: 20,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  optionText: {
    flex: 1,
    fontSize: 16,
  },
  check: {
    fontSize: 16,
    fontWeight: "600",
  },
});
