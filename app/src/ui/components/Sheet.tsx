import { useContext, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { useLayoutMode } from "../../hooks/useLayoutMode";
import { SheetIcon, type SheetIconName } from "../icons/sheetIcons";
import { useCloseWithOverlays } from "../overlays";
import { OVERLAY, PANEL_SHADOW, colors, type ThemeColors } from "../theme";
import { isHovered } from "./interaction";
import { SheetContext } from "./sheetContext";

export const SHEET_RADIUS = 22;
export const SHEET_WIDTH = 480;
export const SMALL_SHEET_WIDTH = 380;

type RoundButtonProps = {
  icon: SheetIconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  theme: ThemeColors;
};

/** A round icon button on the quiet tint, for example ✕ or the month arrows. */
export function RoundButton({ icon, label, onPress, disabled = false, theme }: RoundButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={(state) => [
        styles.round,
        { backgroundColor: theme.fill },
        (isHovered(state) || state.pressed) && { backgroundColor: theme.line },
        disabled && styles.disabled,
      ]}
    >
      <SheetIcon name={icon} size={16} color={theme.accent} />
    </Pressable>
  );
}

export function IconTile({ icon, theme }: { icon: SheetIconName; theme: ThemeColors }) {
  return (
    <View style={[styles.tile, { backgroundColor: theme.fill }]}>
      <SheetIcon name={icon} color={theme.accent} />
    </View>
  );
}

/** The short bar at the top of a bottom sheet. */
export function Grabber({ theme }: { theme: ThemeColors }) {
  return <View style={[styles.grabber, { backgroundColor: theme.control }]} />;
}

export function SheetHeader({ title, onClose, theme }: { title: string; onClose: () => void; theme: ThemeColors }) {
  return (
    <View style={styles.header}>
      <Text allowFontScaling accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.ink }]}>
        {title}
      </Text>
      <RoundButton icon="close" label="Close" onPress={onClose} theme={theme} />
    </View>
  );
}

/** A group of rows in a rounded box, with an optional small title above it. */
export function SheetBox({ title, children, theme }: { title?: string; children?: ReactNode; theme: ThemeColors }) {
  return (
    <View style={styles.group}>
      {title ? (
        <Text allowFontScaling accessibilityRole="header" style={[styles.groupTitle, { color: theme.accent }]}>
          {title}
        </Text>
      ) : null}
      <View style={[styles.box, { backgroundColor: theme.row, borderColor: theme.line }]}>
        <View style={styles.boxRows}>{children}</View>
      </View>
    </View>
  );
}

type SheetProps = {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** The buttons at the end of the sheet. */
  footer?: ReactNode;
  /** The width on the wide layout. */
  maxWidth?: number;
  testID?: string;
  theme?: ThemeColors;
  children?: ReactNode;
};

/** A sheet above the page: from the bottom on a phone, a centred card on the wide layout. */
export function Sheet({ visible, title, onClose, footer, maxWidth = SMALL_SHEET_WIDTH, testID, theme = colors.light, children }: SheetProps) {
  const wide = useLayoutMode() === "sidebar";
  const bottomInset = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  useCloseWithOverlays(visible, onClose);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <SheetContext.Provider value>
        <View style={[styles.root, wide && styles.rootWide]}>
          <Pressable accessibilityLabel="Close" style={styles.backdrop} onPress={onClose} />
          <View
            testID={testID}
            accessibilityViewIsModal
            style={[
              wide ? [styles.card, { maxWidth }] : [styles.bottomSheet, { paddingBottom: Math.max(8, bottomInset) }],
              { backgroundColor: theme.raised },
            ]}
          >
            {wide ? null : <Grabber theme={theme} />}
            <SheetHeader title={title} onClose={onClose} theme={theme} />
            <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
              {children}
            </ScrollView>
            {footer ? <View style={styles.footer}>{footer}</View> : null}
          </View>
        </View>
      </SheetContext.Provider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  round: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  disabled: {
    opacity: 0.35,
  },
  tile: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  grabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: 8,
    alignSelf: "center",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 16,
    paddingBottom: 12,
    paddingHorizontal: 20,
  },
  title: {
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
  },
  group: {
    marginHorizontal: 20,
    marginBottom: 12,
  },
  groupTitle: {
    fontSize: 13,
    paddingTop: 4,
    paddingBottom: 8,
    paddingHorizontal: 4,
  },
  box: {
    borderWidth: 1,
    borderRadius: 14,
    overflow: "hidden",
  },
  // The box clips the line below the last row.
  boxRows: {
    marginBottom: -1,
  },
  root: {
    flex: 1,
  },
  rootWide: {
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: OVERLAY,
  },
  // On a tablet the sheet keeps a phone-like width in the middle, away from the rounded screen corners.
  bottomSheet: {
    marginTop: "auto",
    width: "100%",
    maxWidth: 520,
    maxHeight: "85%",
    alignSelf: "center",
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
  },
  card: {
    width: "100%",
    maxHeight: "100%",
    paddingBottom: 8,
    borderRadius: SHEET_RADIUS,
    overflow: "hidden",
    ...PANEL_SHADOW,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 8,
    paddingBottom: 12,
    paddingHorizontal: 20,
  },
});
