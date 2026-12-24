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
import { Badge } from "../components/Badge";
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
            style={[styles.archivedHeader, { backgroundColor: theme.groupHeader, borderColor: theme.line }]}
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
                      <Badge label="Archived" theme={theme} />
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

export const formStyles = StyleSheet.create({
  /** The tabs above the fields. */
  typeBar: {
    paddingHorizontal: 20,
    paddingBottom: 14,
  },
  // The negative margin keeps the 32 point touch height, but centres the text on the line of the label.
  input: {
    fontSize: 15,
    fontWeight: "500",
    textAlign: "right",
    minHeight: 32,
    marginVertical: -4,
    // The focus ring of the browser gets some space, and the text keeps the line of the other values.
    paddingVertical: 0,
    paddingHorizontal: 6,
    marginRight: -6,
    borderRadius: 6,
  },
  note: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 24,
    paddingBottom: 12,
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
});
