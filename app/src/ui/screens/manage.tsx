import { useQuery } from "@powersync/react";
import { useRef, useState, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
  type ViewStyle,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import type { UserSettings } from "../../generated/schema";
import { isHovered } from "../components/interaction";
import { ListRow, type ListRowDetail } from "../components/ListRow";
import { PALETTE } from "../palette";
import { colors, resolveTheme, type ThemeColors } from "../theme";

// Shared parts of the Categories and Accounts screens and their forms.

export type ScreenPlatform = "ios" | "web";

export function defaultPlatform(): ScreenPlatform {
  return Platform.OS === "web" ? "web" : "ios";
}

export function useScreenSettings(): { settings: UserSettings | undefined; theme: ThemeColors } {
  const { data } = useQuery<UserSettings>("SELECT * FROM user_settings LIMIT 1");
  const scheme = useColorScheme();
  const settings = data[0];
  return { settings, theme: colors[resolveTheme(settings?.theme ?? "system", scheme ?? "light")] };
}

export { PALETTE };

/** Note in a form in place of a hidden action, for example Delete of a record in use. */
export function FormNote({ text, theme }: { text: string; theme: ThemeColors }) {
  return (
    <Text allowFontScaling style={[formStyles.note, { color: theme.accent }]}>
      {text}
    </Text>
  );
}

/** The iOS keyboard in the colours of the app theme. */
export function keyboardAppearance(theme: ThemeColors): "dark" | "light" {
  return theme === colors.dark ? "dark" : "light";
}

export function ColorPalette({
  value,
  onChange,
  theme,
}: {
  value: string;
  onChange: (color: string) => void;
  theme: ThemeColors;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Colour" style={styles.grid}>
      {PALETTE.map((option) => {
        const selected = option.hex.toLowerCase() === value.toLowerCase();
        return (
          <Pressable
            key={option.hex}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected }} aria-checked={selected}
            onPress={() => onChange(option.hex)}
            style={[styles.swatch, { backgroundColor: option.hex, borderColor: selected ? theme.ink : "transparent" }]}
          />
        );
      })}
    </View>
  );
}

/** The person glyph of the Accounts list, painted in the account colour. */
export function PersonIcon({ color, size = 30, testID }: { color: string; size?: number; testID?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32" color={color} testID={testID}>
      <Circle cx={16} cy={11} r={7} fill={color} />
      <Path d="M3 29c0-7 6-11 13-11s13 4 13 11Z" fill={color} />
    </Svg>
  );
}

export type ListItem = { id: string; name: string };

const DEFAULT_ROW_HEIGHT = 50;

type ReorderListProps<T extends ListItem> = {
  items: T[];
  archived: T[];
  platform: ScreenPlatform;
  theme: ThemeColors;
  icon: (item: T) => ReactNode;
  detail?: (item: T) => ListRowDetail | undefined;
  onOpen: (id: string) => void;
  /** Gets all active IDs in the new order. */
  onReorder: (ids: string[]) => void;
  onRestore: (id: string) => void;
  footer?: ReactNode;
};

/**
 * The active items, which a long-press (iOS) or a drag handle (web) moves,
 * and below them the collapsed "Archived" section.
 */
export function ReorderList<T extends ListItem>({
  items,
  archived,
  platform,
  theme,
  icon,
  detail,
  onOpen,
  onReorder,
  onRestore,
  footer,
}: ReorderListProps<T>) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  function move(from: number, steps: number) {
    const to = Math.min(items.length - 1, Math.max(0, from + steps));
    if (to === from) return;
    const ids = items.map((item) => item.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    onReorder(ids);
  }

  return (
    <ScrollView scrollEnabled={draggingId === null} contentContainerStyle={styles.listContent}>
      <View testID="active-list">
        {items.map((item, index) => (
          <ReorderItem
            key={item.id}
            item={item}
            platform={platform}
            theme={theme}
            icon={icon(item)}
            detail={detail?.(item)}
            dragging={draggingId === item.id}
            onStartDrag={() => setDraggingId(item.id)}
            onEndDrag={(steps) => {
              setDraggingId(null);
              move(index, steps);
            }}
            onOpen={() => onOpen(item.id)}
          />
        ))}
      </View>
      {archived.length > 0 ? (
        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Archived (${archived.length})`}
            accessibilityState={{ expanded: archivedOpen }} aria-expanded={archivedOpen}
            onPress={() => setArchivedOpen((open) => !open)}
            style={[styles.archivedHeader, { borderColor: theme.line }]}
          >
            <Text allowFontScaling style={[styles.archivedTitle, { color: theme.ink }]}>
              {archivedOpen ? "▾" : "▸"} Archived ({archived.length})
            </Text>
          </Pressable>
          {archivedOpen
            ? archived.map((item) => (
                <RowWithAction
                  key={item.id}
                  theme={theme}
                  row={
                    <View style={styles.archivedRow}>
                      <ListRow title={item.name} icon={icon(item)} onPress={() => onOpen(item.id)} theme={theme} />
                    </View>
                  }
                  action={
                    <View style={styles.archivedActions}>
                      <Text allowFontScaling style={[styles.archivedTag, { color: theme.accent, borderColor: theme.accent }]}>
                        Archived
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Restore ${item.name}`}
                        onPress={() => onRestore(item.id)}
                        hitSlop={8}
                      >
                        <Text allowFontScaling style={[styles.restore, { color: theme.accent }]}>
                          Restore
                        </Text>
                      </Pressable>
                    </View>
                  }
                />
              ))
            : null}
        </View>
      ) : null}
      {footer}
    </ScrollView>
  );
}

type ReorderItemProps = {
  item: ListItem;
  platform: ScreenPlatform;
  theme: ThemeColors;
  icon: ReactNode;
  detail?: ListRowDetail;
  dragging: boolean;
  onStartDrag: () => void;
  /** steps is the number of rows the item moved, negative for up. */
  onEndDrag: (steps: number) => void;
  onOpen: () => void;
};

function ReorderItem({ item, platform, theme, icon, detail, dragging, onStartDrag, onEndDrag, onOpen }: ReorderItemProps) {
  const startY = useRef<number | null>(null);
  const rowHeight = useRef(DEFAULT_ROW_HEIGHT);
  const [offset, setOffset] = useState(0);

  function reset() {
    startY.current = null;
    setOffset(0);
  }

  const responder = {
    onResponderGrant: (event: GestureResponderEvent) => {
      startY.current = event.nativeEvent.pageY;
      onStartDrag();
    },
    onResponderMove: (event: GestureResponderEvent) => {
      if (startY.current !== null) setOffset(event.nativeEvent.pageY - startY.current);
    },
    onResponderRelease: (event: GestureResponderEvent) => {
      const dy = startY.current === null ? 0 : event.nativeEvent.pageY - startY.current;
      reset();
      onEndDrag(Math.round(dy / rowHeight.current));
    },
    onResponderTerminate: () => {
      reset();
      onEndDrag(0);
    },
  };

  const web = platform === "web";
  return (
    <View
      testID={`reorder-${item.id}`}
      onLayout={(event: LayoutChangeEvent) => {
        if (event.nativeEvent.layout.height > 0) rowHeight.current = event.nativeEvent.layout.height;
      }}
      // On iOS a long-press picks the row up. The next move takes the touch from the row.
      onMoveShouldSetResponderCapture={() => !web && dragging}
      {...(web ? {} : responder)}
      // A long-press that ends without a move puts the row down again.
      onTouchEnd={() => {
        if (!web && dragging && startY.current === null) onEndDrag(0);
      }}
      style={dragging ? [styles.dragging, { transform: [{ translateY: offset }] }] : undefined}
    >
      <RowWithAction
        theme={theme}
        row={<ListRow title={item.name} icon={icon} detail={detail} onPress={onOpen} onLongPress={web ? undefined : onStartDrag} theme={theme} />}
        action={
          web ? (
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={`Drag ${item.name}`}
              onStartShouldSetResponder={() => true}
              {...responder}
              style={styles.handle}
            >
              <Text style={[styles.handleText, { color: theme.accent }]}>⋮⋮</Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}

/** A list row with a control on its right. The control is a sibling of the row, so the web does not nest buttons. */
function RowWithAction({ row, action, theme }: { row: ReactNode; action: ReactNode; theme: ThemeColors }) {
  if (!action) return <>{row}</>;
  return (
    <View style={styles.rowWithAction}>
      <View style={styles.rowMain}>{row}</View>
      <View style={[styles.rowAction, { backgroundColor: theme.row, borderBottomColor: theme.line }]}>{action}</View>
    </View>
  );
}

export function FormHeader({
  title,
  platform,
  canSave,
  onCancel,
  onSave,
  saveTestID,
  theme,
}: {
  title: string;
  platform: ScreenPlatform;
  canSave: boolean;
  onCancel: () => void;
  onSave: () => void;
  saveTestID?: string;
  theme: ThemeColors;
}) {
  const web = platform === "web";
  return (
    <View style={[styles.header, { backgroundColor: theme.paper, borderBottomColor: theme.line }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={web ? "Close" : "Cancel"}
        onPress={onCancel}
        hitSlop={8}
        style={(state) => [styles.headerButton, styles.closeButton, (isHovered(state) || state.pressed) && { backgroundColor: theme.hover }]}
      >
        <Text allowFontScaling style={[styles.headerText, { color: theme.ink }]}>
          {web ? "✕" : "Cancel"}
        </Text>
      </Pressable>
      <Text
        allowFontScaling
        accessibilityRole="header"
        numberOfLines={1}
        // iOS centres the title between Cancel and Save, as in a navigation bar.
        style={[styles.title, !web && styles.titleCentred, { color: theme.ink }]}
      >
        {title}
      </Text>
      <Pressable
        testID={saveTestID}
        accessibilityRole="button"
        accessibilityLabel="Save"
        accessibilityState={{ disabled: !canSave }} aria-disabled={!canSave}
        disabled={!canSave}
        onPress={onSave}
        hitSlop={8}
        style={(state) => [
          styles.headerButton,
          styles.saveButton,
          canSave && (isHovered(state) || state.pressed) && { backgroundColor: theme.hover },
        ]}
      >
        <Text allowFontScaling style={[styles.headerText, styles.save, { color: theme.accent, opacity: canSave ? 1 : 0.4 }]}>
          {web ? "SAVE" : "Save"}
        </Text>
      </Pressable>
    </View>
  );
}

/** A form row: the label on the left, the control on the right, as in the mockup. */
export function FormField({
  label,
  error,
  errorTestID,
  theme,
  children,
}: {
  label: string;
  error?: string;
  errorTestID?: string;
  theme: ThemeColors;
  children: ReactNode;
}) {
  return (
    <View style={[styles.field, { backgroundColor: theme.row, borderBottomColor: theme.line }]}>
      <Text allowFontScaling style={[styles.label, { color: theme.accent }]}>
        {label}
      </Text>
      <View style={styles.fieldValue}>
        {children}
        {error ? (
          <Text allowFontScaling testID={errorTestID} style={[styles.error, { color: theme.listRed }]}>
            {error}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** Archive, Restore or Delete at the bottom of a form: a filled button in the action colour. */
export function FormAction({
  label,
  onPress,
  color,
  testID,
}: {
  label: string;
  onPress: () => void;
  color: string;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(state) => [styles.action, { backgroundColor: color, opacity: state.pressed ? 0.75 : isHovered(state) ? 0.9 : 1 }]}
    >
      <Text allowFontScaling style={styles.actionText}>
        {label.toUpperCase()}
      </Text>
    </Pressable>
  );
}

export const formStyles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingBottom: 24,
  },
  typeBar: {
    alignItems: "center",
    padding: 14,
  },
  // The negative margin keeps the 32 point touch height, but centres the text on the line of the label.
  input: {
    fontSize: 16,
    minHeight: 32,
    marginVertical: -4,
  },
  error: {
    fontSize: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  note: {
    fontSize: 13,
    textAlign: "center",
    marginTop: 16,
    marginHorizontal: 18,
  },
});

const styles = StyleSheet.create({
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  swatch: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 3,
  },
  listContent: {
    paddingBottom: 24,
  },
  dragging: {
    zIndex: 1,
    opacity: 0.9,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  handle: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    // react-native-web accepts any CSS cursor. The React Native types list only "auto" and "pointer".
    cursor: "grab" as ViewStyle["cursor"],
  },
  handleText: {
    fontSize: 16,
    letterSpacing: -4,
    opacity: 0.45,
  },
  archivedHeader: {
    marginTop: 16,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    backgroundColor: "rgba(0,0,0,0.08)",
  },
  archivedTitle: {
    fontSize: 13,
  },
  archivedRow: {
    opacity: 0.55,
  },
  archivedActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    // With the 8 of rowAction, Restore keeps the 14 margin of the row content from the edge.
    paddingRight: 6,
  },
  archivedTag: {
    fontSize: 11,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    overflow: "hidden",
  },
  restore: {
    fontSize: 15,
    fontWeight: "500",
  },
  rowWithAction: {
    flexDirection: "row",
  },
  rowMain: {
    flex: 1,
  },
  rowAction: {
    justifyContent: "center",
    paddingRight: 8,
    borderBottomWidth: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 58,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
  },
  headerButton: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
  },
  closeButton: {
    alignItems: "center",
    borderRadius: 22,
  },
  saveButton: {
    alignItems: "center",
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  headerText: {
    fontSize: 20,
  },
  save: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: 1,
  },
  title: {
    flex: 1,
    fontSize: 20,
  },
  titleCentred: {
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
  field: {
    flexDirection: "row",
    alignItems: "flex-start",
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  // Wide enough for "Opening balance" on one line.
  label: {
    width: 112,
    fontSize: 13,
    paddingTop: 3,
  },
  fieldValue: {
    flex: 1,
    minWidth: 0,
  },
  error: {
    fontSize: 13,
    marginTop: 4,
  },
  action: {
    alignItems: "center",
    paddingVertical: 11,
    marginTop: 16,
    marginHorizontal: 18,
    borderRadius: 4,
  },
  actionText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "500",
    letterSpacing: 1,
  },
});
