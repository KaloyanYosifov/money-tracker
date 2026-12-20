import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import type { AuthError } from "../../auth/oidc";
import { Texture } from "../Texture";
import { colors, MONO_FONT } from "../theme";

// The auth screens show before any user settings exist, so they always use the light paper style.
const theme = colors.light;

export function authErrorMessage(error: AuthError): string {
  return error === "network" ? "No connection. Try again." : "Something went wrong. Try again.";
}

export function AuthScreen({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <Texture kind="paper" style={styles.fill}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <View style={[styles.card, { backgroundColor: theme.row, borderColor: theme.line }]}>
          <Text style={[styles.brand, { color: theme.accent }]}>Money Tracker</Text>
          <Text accessibilityRole="header" allowFontScaling style={[styles.title, { color: theme.ink }]}>
            {title}
          </Text>
          {text ? <Text style={[styles.text, { color: theme.ink }]}>{text}</Text> : null}
          {children}
        </View>
      </ScrollView>
    </Texture>
  );
}

export function AuthButton({
  label,
  onPress,
  disabled,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }} aria-disabled={!!disabled}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, { backgroundColor: theme.accent }, disabled && styles.disabled]}
    >
      <Text style={[styles.buttonLabel, { color: theme.row }]}>{label}</Text>
    </Pressable>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  if (!message) {
    return null;
  }
  return (
    <Text accessibilityRole="alert" style={[styles.error, { color: theme.listRed }]}>
      {message}
    </Text>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 20,
  },
  card: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 420,
    borderWidth: 1,
    borderRadius: 6,
    padding: 24,
  },
  brand: {
    fontFamily: MONO_FONT,
    fontSize: 14,
    marginBottom: 6,
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    marginBottom: 12,
  },
  text: {
    fontSize: 15,
    lineHeight: 21,
    marginBottom: 10,
  },
  button: {
    borderRadius: 4,
    paddingVertical: 12,
    alignItems: "center",
    marginTop: 6,
  },
  disabled: {
    opacity: 0.45,
  },
  buttonLabel: {
    fontSize: 16,
    fontWeight: "700",
  },
  error: {
    fontSize: 15,
    marginBottom: 10,
  },
});
