import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { periodFor, today as currentDay } from "../../domain/period";
import { colors, type ThemeColors } from "../theme";
import { Button } from "./Button";
import { isHovered } from "./interaction";
import { RoundButton, Sheet } from "./Sheet";

// Plain calendar dates as `YYYY-MM-DD`. The math runs in UTC, so the local time zone never shifts a day.

const DAY_MS = 86_400_000;

function toUtc(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function fromUtc(utc: Date): string {
  return utc.toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  return fromUtc(new Date(toUtc(date).getTime() + n * DAY_MS));
}

/** The first day of the month `n` months after the month of `date`. */
export function addMonths(date: string, n: number): string {
  const utc = toUtc(date);
  return fromUtc(new Date(Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth() + n, 1)));
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function monthEnd(date: string): string {
  return addDays(addMonths(date, 1), -1);
}

/** The 42 days (6 weeks) of the grid for the month of `month`, from the week start on or before its first day. */
export function monthGrid(month: string, weekStartDay: number): string[] {
  const start = periodFor(monthStart(month), "weekly", {
    week_start_day: weekStartDay,
    month_start_day: 1,
    year_start_month: 1,
  }).start;
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

function format(date: string, locale: string | undefined, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(toUtc(date));
}

/** "Today", "Yesterday", else for example "Thu, 22 Oct 2026". */
export function dateFieldLabel(date: string, locale?: string, today: string = currentDay()): string {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  const weekday = format(date, locale, { weekday: "short" });
  return `${weekday}, ${format(date, locale, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** Spoken name of a day cell, for example "22 October 2026". */
export function dayAccessibilityLabel(date: string, locale?: string): string {
  return format(date, locale, { day: "numeric", month: "long", year: "numeric" });
}

function inRange(date: string, minDate?: string, maxDate?: string): boolean {
  return (!minDate || date >= minDate) && (!maxDate || date <= maxDate);
}

function clamp(date: string, minDate?: string, maxDate?: string): string {
  if (minDate && date < minDate) return minDate;
  if (maxDate && date > maxDate) return maxDate;
  return date;
}

const ARROWS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

export type CalendarKeyResult = { type: "close" } | { type: "select"; date: string } | { type: "move"; date: string } | null;

/** What a key does in the calendar on the web: Escape closes, the arrows move the cursor, Enter selects it. */
export function calendarKey(key: string, cursor: string, minDate?: string, maxDate?: string): CalendarKeyResult {
  if (key === "Escape") return { type: "close" };
  if (key === "Enter") return inRange(cursor, minDate, maxDate) ? { type: "select", date: cursor } : null;
  const step = ARROWS[key];
  if (step === undefined) return null;
  const next = addDays(cursor, step);
  return inRange(next, minDate, maxDate) ? { type: "move", date: next } : null;
}

type CalendarSheetProps = {
  visible: boolean;
  /** The selected day as `YYYY-MM-DD`, or "" for none. */
  value: string;
  onChange: (date: string) => void;
  onClose: () => void;
  /** 0 is Sunday, as in UserSettings.week_start_day. */
  weekStartDay?: number;
  minDate?: string;
  maxDate?: string;
  title?: string;
  locale?: string;
  today?: string;
  theme?: ThemeColors;
};

/** A month calendar in a sheet. A selected day closes it. */
export function CalendarSheet({
  visible,
  value,
  onChange,
  onClose,
  weekStartDay = 1,
  minDate,
  maxDate,
  title = "Date",
  locale,
  today = currentDay(),
  theme = colors.light,
}: CalendarSheetProps) {
  const initial = () => clamp(value || today, minDate, maxDate);
  const [month, setMonth] = useState(() => monthStart(initial()));
  const [cursor, setCursor] = useState<string | null>(null);
  const [wasVisible, setWasVisible] = useState(visible);

  // Each opening starts at the month of the value.
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setMonth(monthStart(initial()));
      setCursor(null);
    }
  }

  function select(date: string) {
    onChange(date);
    onClose();
  }

  const keyState = useRef({ cursor: cursor ?? initial(), minDate, maxDate, select, onClose });
  useEffect(() => {
    keyState.current = { cursor: cursor ?? initial(), minDate, maxDate, select, onClose };
  });

  useEffect(() => {
    if (Platform.OS !== "web" || !visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const state = keyState.current;
      const result = calendarKey(event.key, state.cursor, state.minDate, state.maxDate);
      if (!result) return;
      event.preventDefault();
      event.stopPropagation();
      if (result.type === "close") state.onClose();
      else if (result.type === "select") state.select(result.date);
      else {
        setCursor(result.date);
        setMonth(monthStart(result.date));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [visible]);

  const days = monthGrid(month, weekStartDay);
  const prevMonth = addMonths(month, -1);
  const nextMonth = addMonths(month, 1);
  const canPrev = !minDate || monthEnd(prevMonth) >= minDate;
  const canNext = !maxDate || nextMonth <= maxDate;
  const yesterday = addDays(today, -1);

  const chip = (label: string, date: string) => {
    const enabled = inRange(date, minDate, maxDate);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !enabled }}
        disabled={!enabled}
        onPress={() => select(date)}
        style={(state) => [
          styles.chip,
          { backgroundColor: isHovered(state) ? theme.line : theme.fill },
          !enabled && styles.disabled,
        ]}
      >
        <Text allowFontScaling style={[styles.chipText, { color: theme.ink }]}>
          {label}
        </Text>
      </Pressable>
    );
  };

  return (
    <Sheet
      visible={visible}
      title={title}
      onClose={onClose}
      footer={<Button label="Cancel" variant="text" onPress={onClose} theme={theme} />}
      testID="calendar-sheet"
      theme={theme}
    >
      <View style={styles.chips}>
        {chip("Today", today)}
        {chip("Yesterday", yesterday)}
      </View>
      <View style={styles.header}>
        <Text allowFontScaling accessibilityRole="header" accessibilityLiveRegion="polite" style={[styles.month, { color: theme.ink }]}>
          {format(month, locale, { month: "long", year: "numeric" })}
        </Text>
        <RoundButton icon="left" label="Previous month" disabled={!canPrev} onPress={() => setMonth(prevMonth)} theme={theme} />
        <RoundButton icon="right" label="Next month" disabled={!canNext} onPress={() => setMonth(nextMonth)} theme={theme} />
      </View>
      <View style={styles.grid}>
        <View style={styles.week}>
          {days.slice(0, 7).map((day) => (
            <Text key={day} allowFontScaling style={[styles.weekday, { color: theme.accent }]}>
              {format(day, locale, { weekday: "short" })}
            </Text>
          ))}
        </View>
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <View key={row} style={styles.week}>
            {days.slice(row * 7, row * 7 + 7).map((day) => {
              const enabled = inRange(day, minDate, maxDate);
              const selected = day === value;
              const isToday = day === today;
              const outside = day.slice(0, 7) !== month.slice(0, 7);
              return (
                <Pressable
                  key={day}
                  testID={`day-${day}`}
                  accessibilityRole="button"
                  accessibilityLabel={dayAccessibilityLabel(day, locale)}
                  accessibilityHint={isToday ? "Today" : undefined}
                  accessibilityState={{ selected, disabled: !enabled }}
                  aria-selected={selected}
                  disabled={!enabled}
                  onPress={() => select(day)}
                  style={styles.cell}
                >
                  {(state) => (
                    <View
                      testID={`day-${day}-mark`}
                      style={[
                        styles.mark,
                        isHovered(state) && !selected && { backgroundColor: theme.fill },
                        isToday && { borderColor: theme.accent },
                        selected && { backgroundColor: theme.accent, borderColor: theme.accent },
                        cursor === day && { borderColor: theme.ink, borderStyle: "dashed" },
                      ]}
                    >
                      <Text
                        allowFontScaling
                        style={[
                          styles.dayText,
                          { color: selected ? theme.paper : theme.ink },
                          isToday && styles.todayText,
                          outside && !selected && styles.outside,
                          !enabled && styles.disabled,
                        ]}
                      >
                        {Number(day.slice(8))}
                      </Text>
                    </View>
                  )}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </Sheet>
  );
}

type DateFieldProps = {
  /** `YYYY-MM-DD`, or "" for no date (only with allowEmpty). */
  value: string;
  onChange: (date: string) => void;
  /** Shown left of the value and as the title of the calendar. Leave it out inside a labelled Field. */
  label?: string;
  /** Adds a Clear action. An empty value shows the placeholder. */
  allowEmpty?: boolean;
  placeholder?: string;
  minDate?: string;
  maxDate?: string;
  /** 0 is Sunday, as in UserSettings.week_start_day. */
  weekStartDay?: number;
  /** Called when the calendar opens and closes, for example to pause the keyboard shortcuts of a form. */
  onOpenChange?: (open: boolean) => void;
  locale?: string;
  today?: string;
  theme?: ThemeColors;
  accessibilityLabel?: string;
  testID?: string;
};

/** A date as "Today", "Yesterday" or "Thu, 22 Oct 2026". A press opens the CalendarSheet. */
export function DateField({
  value,
  onChange,
  label,
  allowEmpty = false,
  placeholder = "None",
  minDate,
  maxDate,
  weekStartDay,
  onOpenChange,
  locale,
  today = currentDay(),
  theme = colors.light,
  accessibilityLabel,
  testID,
}: DateFieldProps) {
  const [open, setOpen] = useState(false);
  const name = accessibilityLabel ?? label ?? "Date";
  const empty = value === "";
  const text = empty ? placeholder : dateFieldLabel(value, locale, today);

  function setOpenState(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }

  return (
    <View style={[styles.field, label !== undefined && [styles.labelled, { backgroundColor: theme.row, borderBottomColor: theme.line }]]}>
      {label !== undefined ? (
        <Text allowFontScaling style={[styles.label, { color: theme.ink }]}>
          {label}
        </Text>
      ) : null}
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${text}`}
        onPress={() => setOpenState(true)}
        style={(state) => [styles.value, isHovered(state) && { backgroundColor: theme.fill }]}
      >
        <Text allowFontScaling style={[styles.valueText, { color: empty ? theme.accent : theme.ink }]}>
          {text}
        </Text>
        <Text allowFontScaling style={[styles.chevron, { color: theme.accent }]}>
          ›
        </Text>
      </Pressable>
      {allowEmpty && !empty ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Clear ${name}`}
          onPress={() => onChange("")}
          hitSlop={8}
          style={(state) => [styles.clear, isHovered(state) && { backgroundColor: theme.fill }]}
        >
          <Text allowFontScaling style={[styles.clearText, { color: theme.accent }]}>
            Clear
          </Text>
        </Pressable>
      ) : null}
      <CalendarSheet
        visible={open}
        value={value}
        onChange={onChange}
        onClose={() => setOpenState(false)}
        weekStartDay={weekStartDay}
        minDate={minDate}
        maxDate={maxDate}
        title={label ?? accessibilityLabel}
        locale={locale}
        today={today}
        theme={theme}
      />
    </View>
  );
}

const CELL = 38;

const styles = StyleSheet.create({
  chips: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  chip: {
    borderRadius: 16,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  chipText: {
    fontSize: 13,
    fontWeight: "500",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 26,
    paddingRight: 20,
    paddingBottom: 8,
  },
  month: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
  },
  grid: {
    paddingHorizontal: 14,
  },
  week: {
    flexDirection: "row",
  },
  weekday: {
    flex: 1,
    textAlign: "center",
    fontSize: 11,
    fontWeight: "500",
    paddingBottom: 6,
  },
  cell: {
    flex: 1,
    height: CELL + 2,
    alignItems: "center",
    justifyContent: "center",
  },
  mark: {
    width: CELL,
    height: CELL,
    borderRadius: CELL / 2,
    borderWidth: 1.5,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  dayText: {
    fontSize: 16,
  },
  todayText: {
    fontWeight: "700",
  },
  outside: {
    opacity: 0.4,
  },
  disabled: {
    opacity: 0.25,
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
  },
  labelled: {
    minHeight: 52,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  label: {
    fontSize: 15,
  },
  value: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    minHeight: 32,
    borderRadius: 4,
  },
  valueText: {
    fontSize: 15,
    fontWeight: "500",
    flexShrink: 1,
    textAlign: "right",
  },
  chevron: {
    fontSize: 20,
  },
  clear: {
    marginLeft: 8,
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderRadius: 4,
  },
  clearText: {
    fontSize: 14,
  },
});
