import { useState } from "react";
import { Pressable, StyleSheet, Text, type PressableStateCallbackType } from "react-native";

import { periodFor, today as currentDay, type Period, type PeriodKind, type PeriodSettings } from "../../domain/period";
import { colors, type ThemeColors } from "../theme";
import { Button } from "./Button";
import { DateField } from "./DateField";
import { isHovered } from "./interaction";
import { Sheet, SheetBox } from "./Sheet";

type Props = {
  visible: boolean;
  kind: PeriodKind;
  period: Period;
  settings: PeriodSettings;
  onSelect: (kind: PeriodKind, period: Period) => void;
  onClose: () => void;
  today?: string;
  /** Opens with the From and To fields of the custom range in view. */
  initialCustom?: boolean;
  theme?: ThemeColors;
};

const options: { kind: Exclude<PeriodKind, "custom" | "daily" | "biweekly">; label: string }[] = [
  { kind: "weekly", label: "Week" },
  { kind: "monthly", label: "Month" },
  { kind: "yearly", label: "Year" },
];

/** The day that a change of the kind keeps in view: today if it is in the period, else the first day. */
export function periodAnchor(period: Period, today: string = currentDay()): string {
  return today >= period.start && today <= period.end ? today : period.start;
}

/**
 * Week, Month, Year or a custom range with a From and a To date field.
 * The fields start from `period` when the picker mounts. Remount it (for example with a key) to reset them.
 */
export function PeriodPicker({ visible, kind, period, settings, onSelect, onClose, today, initialCustom = false, theme = colors.light }: Props) {
  const [custom, setCustom] = useState(initialCustom);
  const [from, setFrom] = useState(period.start);
  const [to, setTo] = useState(period.end);
  const [error, setError] = useState<string | null>(null);

  const anchor = periodAnchor(period, today);

  function applyCustom() {
    if (from > to) {
      setError("From must be on or before To.");
    } else {
      onSelect("custom", { start: from, end: to });
    }
  }

  const itemStyle = (state: PressableStateCallbackType) => [
    styles.item,
    { borderBottomColor: theme.line },
    (isHovered(state) || state.pressed) && { backgroundColor: theme.fill },
  ];
  const itemText = (label: string, selected: boolean) => (
    <>
      <Text allowFontScaling style={[styles.itemText, { color: theme.ink }, selected && styles.itemTextOn]}>
        {label}
      </Text>
      {selected ? (
        <Text allowFontScaling style={[styles.itemText, { color: theme.accent }]}>
          ✓
        </Text>
      ) : null}
    </>
  );

  return (
    <Sheet
      visible={visible}
      title="Period"
      onClose={onClose}
      footer={custom ? <Button label="Apply" variant="primary" onPress={applyCustom} theme={theme} /> : undefined}
      theme={theme}
    >
      <SheetBox theme={theme}>
        {options.map((option) => (
          <Pressable
            key={option.kind}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: option.kind === kind }} aria-selected={option.kind === kind}
            onPress={() => onSelect(option.kind, periodFor(anchor, option.kind, settings))}
            style={itemStyle}
          >
            {itemText(option.label, option.kind === kind)}
          </Pressable>
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Custom"
          accessibilityState={{ selected: kind === "custom", expanded: custom }} aria-selected={kind === "custom"} aria-expanded={custom}
          onPress={() => setCustom(true)}
          style={itemStyle}
        >
          {itemText("Custom", kind === "custom")}
        </Pressable>
      </SheetBox>
      {custom ? (
        <SheetBox theme={theme}>
          {/* The calendars keep From on or before To. */}
          <DateField
            label="From"
            value={from}
            onChange={setFrom}
            maxDate={to}
            weekStartDay={settings.week_start_day}
            today={today}
            theme={theme}
          />
          <DateField
            label="To"
            value={to}
            onChange={setTo}
            minDate={from}
            weekStartDay={settings.week_start_day}
            today={today}
            theme={theme}
          />
        </SheetBox>
      ) : null}
      {error ? (
        <Text allowFontScaling accessibilityRole="alert" style={[styles.error, { color: theme.listRed }]}>
          {error}
        </Text>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  item: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  itemText: {
    fontSize: 16,
  },
  itemTextOn: {
    fontWeight: "600",
  },
  error: {
    fontSize: 13,
    paddingHorizontal: 24,
    paddingBottom: 8,
  },
});
