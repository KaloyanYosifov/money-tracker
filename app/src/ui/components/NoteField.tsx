import { StyleSheet, Text, TextInput, View } from "react-native";

import { colors, type ThemeColors } from "../theme";
import { SheetBox } from "./Sheet";

type Props = {
  value: string;
  onChangeText: (text: string) => void;
  error?: string;
  errorTestID?: string;
  testID?: string;
  theme: ThemeColors;
};

/** The note of a form: a box of its own, without a label. */
export function NoteField({ value, onChangeText, error, errorTestID, testID, theme }: Props) {
  return (
    <SheetBox theme={theme}>
      <View style={styles.note}>
        <TextInput
          testID={testID}
          accessibilityLabel="Note"
          allowFontScaling
          multiline
          placeholder="Add a note"
          placeholderTextColor={theme.accent}
          keyboardAppearance={theme === colors.dark ? "dark" : "light"}
          value={value}
          onChangeText={onChangeText}
          style={[styles.input, { color: theme.ink }]}
        />
        {error ? (
          <Text allowFontScaling testID={errorTestID} style={[styles.error, { color: theme.listRed }]}>
            {error}
          </Text>
        ) : null}
      </View>
    </SheetBox>
  );
}

const styles = StyleSheet.create({
  note: {
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  input: {
    fontSize: 15,
    lineHeight: 21,
    minHeight: 44,
    padding: 0,
    textAlignVertical: "top",
  },
  error: {
    fontSize: 12,
    marginTop: 4,
  },
});
