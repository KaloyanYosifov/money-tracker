import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useLayoutMode } from "../../hooks/useLayoutMode";
import { QuestionHost } from "../components/QuestionHost";
import { SHEET_RADIUS, SHEET_WIDTH } from "../components/Sheet";
import { useScreenSettings } from "../screens/manage";
import { OVERLAY, PANEL_SHADOW } from "../theme";
import { BottomInsetContext } from "./bottomInset";
import { CARD_WIDTH } from "./Sidebar";

/**
 * A screen outside the tabs (Settings, the forms). In the browser layout it shows
 * as a content card above the dimmed page, so the sidebar and the page stay in view.
 * A form is a smaller dialog with the height of its fields, and a bottom sheet in a narrow browser.
 * Both layouts render the same views and change only the styles, so the screen keeps
 * its state (for example typed input) when the window crosses the sidebar width.
 */
export function DeskScreen({ form = false, children }: { form?: boolean; children: ReactNode }) {
  const mode = useLayoutMode();
  const { theme } = useScreenSettings();
  const insets = useSafeAreaInsets();
  const desk = mode === "sidebar";
  // Phone: the content keeps clear of the notch (landscape) and the rounded corners.
  // The scroll content takes the bottom inset itself (see useBottomInset), so it scrolls below the home indicator.
  const phone = [styles.fill, { paddingLeft: insets.left, paddingRight: insets.right, backgroundColor: form ? theme.raised : theme.paper }];
  const webForm = form && Platform.OS === "web";
  const outer = webForm ? [styles.dialogBackdrop, !desk && styles.sheetBackdrop] : desk ? styles.backdrop : phone;
  const inner = webForm
    ? [desk ? styles.dialog : styles.sheet, { backgroundColor: theme.raised }]
    : desk
      ? [styles.card, { backgroundColor: theme.paper }]
      : styles.fill;
  return (
    <BottomInsetContext.Provider value={desk ? 0 : insets.bottom}>
      <View style={outer}>
        <View style={inner}>{children}</View>
      </View>
      <QuestionHost />
    </BottomInsetContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 22,
    backgroundColor: OVERLAY,
  },
  card: {
    width: CARD_WIDTH,
    flex: 1,
    borderRadius: 8,
    overflow: "hidden",
    ...PANEL_SHADOW,
  },
  dialogBackdrop: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 22,
    backgroundColor: OVERLAY,
  },
  sheetBackdrop: {
    justifyContent: "flex-end",
    paddingHorizontal: 0,
    paddingBottom: 0,
  },
  dialog: {
    width: "100%",
    maxWidth: SHEET_WIDTH,
    maxHeight: "100%",
    borderRadius: SHEET_RADIUS,
    overflow: "hidden",
    ...PANEL_SHADOW,
  },
  sheet: {
    width: "100%",
    maxHeight: "100%",
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    overflow: "hidden",
  },
});
