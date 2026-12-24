import { useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View, type HostInstance, type LayoutChangeEvent, type ScrollViewInstance } from "react-native";

import { useLayoutMode } from "../../hooks/useLayoutMode";
import { useBottomInset } from "../nav/bottomInset";
import type { ThemeColors } from "../theme";
import { Button } from "./Button";
import { Grabber, SheetHeader } from "./Sheet";
import { SheetContext } from "./sheetContext";

/** The height of the iOS keyboard, or 0 while it is hidden. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const show = Keyboard.addListener("keyboardWillShow", (event) => setHeight(event.endCoordinates.height));
    const hide = Keyboard.addListener("keyboardWillHide", () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

/** The space between the focused field and the buttons below it. */
const FIELD_GAP = 12;

type Props = {
  title: string;
  onClose: () => void;
  /** Without onSave the sheet has no buttons, only ✕. */
  onSave?: () => void;
  canSave?: boolean;
  saveTestID?: string;
  /** Delete and Archive buttons: left of Cancel on the wide layout, below Save on a phone. */
  actions?: ReactNode;
  /** An error of the whole form, for example a failed save. */
  error?: string | null;
  theme: ThemeColors;
  children?: ReactNode;
};

/** The frame of each form: a title with ✕, the scrolling fields, and the buttons that stay in view. */
export function FormSheet({ title, onClose, onSave, canSave = true, saveTestID, actions, error, theme, children }: Props) {
  const wide = useLayoutMode() === "sidebar";
  const bottomInset = useBottomInset();
  const keyboard = useKeyboardHeight();
  const bottom = keyboard > 0 ? keyboard : bottomInset;
  const scroll = useRef<ScrollViewInstance>(null);
  const fields = useRef<HostInstance>(null);
  const scrollY = useRef(0);

  // The keyboard makes the scroll area shorter, so the focused field can end up below its edge.
  function showFocusedField(event: LayoutChangeEvent) {
    const visible = event.nativeEvent.layout.height;
    if (keyboard === 0 || !fields.current) return;
    TextInput.State.currentlyFocusedInput()?.measureLayout(fields.current, (_x, y, _width, height) => {
      const end = y + height + FIELD_GAP;
      if (end > scrollY.current + visible) scroll.current?.scrollTo({ y: end - visible, animated: true });
    });
  }

  const save = onSave ? (
    <Button key="save" testID={saveTestID} label="Save" variant="primary" disabled={!canSave} onPress={onSave} theme={theme} />
  ) : null;

  return (
    <SheetContext.Provider value>
      <View style={[Platform.OS === "web" ? styles.fit : styles.fill, { backgroundColor: theme.raised, paddingBottom: save ? bottom : 0 }]}>
        {wide ? null : <Grabber theme={theme} />}
        <SheetHeader title={title} onClose={onClose} theme={theme} />
        <ScrollView
          ref={scroll}
          testID="form-scroll"
          onLayout={showFocusedField}
          onScroll={(event) => {
            scrollY.current = event.nativeEvent.contentOffset.y;
          }}
          scrollEventThrottle={16}
          style={Platform.OS === "web" ? styles.fit : styles.fill}
          contentContainerStyle={{ paddingBottom: save ? 0 : 12 + bottomInset }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View ref={fields}>{children}</View>
        </ScrollView>
        {error ? (
          <Text allowFontScaling accessibilityRole="alert" style={[styles.error, { color: theme.listRed }]}>
            {error}
          </Text>
        ) : null}
        {save ? (
          <View style={wide ? styles.footerWide : styles.footer}>
            {wide ? (
              <>
                <View style={styles.actionsWide}>{actions}</View>
                <Button label="Cancel" variant="text" onPress={onClose} theme={theme} />
                {save}
              </>
            ) : (
              <>
                {save}
                {keyboard > 0 ? null : actions}
              </>
            )}
          </View>
        ) : null}
      </View>
    </SheetContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  // In the browser the sheet has the height of its fields, up to the height of the window.
  fit: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  error: {
    fontSize: 14,
    paddingTop: 8,
    paddingHorizontal: 24,
  },
  footer: {
    gap: 8,
    paddingTop: 8,
    paddingBottom: 12,
    paddingHorizontal: 20,
  },
  footerWide: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 8,
    paddingBottom: 20,
    paddingHorizontal: 20,
  },
  actionsWide: {
    flex: 1,
    flexDirection: "row",
    // The text of the first button starts at the edge of the boxes above it.
    marginLeft: -16,
  },
});
