import { useRef, useState } from "react";
import { Modal, Platform, StyleSheet, Text, View } from "react-native";

import { useQuestionHost, type OpenQuestion } from "../../data/questions";
import { SheetIcon } from "../icons/sheetIcons";
import { useCloseWithOverlays } from "../overlays";
import { useScreenSettings } from "../screens/manage";
import { OVERLAY, PANEL_SHADOW } from "../theme";
import { Button } from "./Button";
import { SHEET_RADIUS } from "./Sheet";
import { SheetContext } from "./sheetContext";

/** Shows the questions of confirmDialog, for example before a delete. */
export function QuestionHost({ base = false }: { base?: boolean }) {
  const question = useQuestionHost(base);
  return question ? <QuestionDialog question={question} /> : null;
}

function QuestionDialog({ question }: { question: OpenQuestion }) {
  const { theme } = useScreenSettings();
  const [visible, setVisible] = useState(true);
  const answer = useRef(false);

  function close(yes: boolean) {
    answer.current = yes;
    setVisible(false);
    // iOS cannot close the form below while the dialog still closes, so there onDismiss gives the answer.
    if (Platform.OS !== "ios") question.answer(yes);
  }
  useCloseWithOverlays(visible, () => close(false));

  return (
    <Modal
      testID="question"
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => close(false)}
      onDismiss={() => question.answer(answer.current)}
    >
      <SheetContext.Provider value>
        <View style={styles.root}>
          <View
            role="alertdialog"
            aria-label={question.title}
            accessibilityViewIsModal
            style={[styles.card, { backgroundColor: theme.raised }]}
          >
            <View style={[styles.icon, { backgroundColor: `${theme.listRed}1f` }]}>
              <SheetIcon name="warning" size={24} color={theme.listRed} />
            </View>
            <Text allowFontScaling accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
              {question.title}
            </Text>
            <Text allowFontScaling style={[styles.text, { color: theme.accent }]}>
              {question.text}
            </Text>
            <View style={styles.buttons}>
              <Button testID="question-yes" label={question.actionLabel} variant="dangerSoft" onPress={() => close(true)} theme={theme} />
              <Button testID="question-no" label="Cancel" variant="text" onPress={() => close(false)} theme={theme} />
            </View>
          </View>
        </View>
      </SheetContext.Provider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    backgroundColor: OVERLAY,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    padding: 20,
    borderRadius: SHEET_RADIUS,
    ...PANEL_SHADOW,
  },
  icon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginTop: 4,
    marginBottom: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
    textAlign: "center",
  },
  text: {
    fontSize: 15,
    lineHeight: 21,
    textAlign: "center",
    marginTop: 8,
  },
  buttons: {
    gap: 8,
    marginTop: 20,
  },
});
