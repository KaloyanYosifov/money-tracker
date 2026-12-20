import { useRouter, type Href } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, Text, TextInput } from "react-native";

import { useAuth } from "../src/auth/AuthProvider";
import { createSetupApi, CURRENCY_CODE, type SetupError } from "../src/data/setup";
import { AuthButton, AuthScreen, ErrorText } from "../src/ui/auth/AuthUI";
import { colors } from "../src/ui/theme";

const theme = colors.light;
const FIELD_LABEL = "Currency (ISO code, for example EUR)";

function errorMessage(error: SetupError): string {
  if (error === "invalid_currency") return "Use a three-letter ISO code, for example EUR.";
  if (error === "network") return "No connection. Try again.";
  if (error === "unauthorized") return "Your session has ended. Log in again, then try again.";
  return "Something went wrong. Try again.";
}

/** The first run of a new user: the currency of the default accounts. */
export default function SetupRoute() {
  const router = useRouter();
  const { getAccessToken } = useAuth();
  const api = useMemo(() => createSetupApi({ getAccessToken }), [getAccessToken]);
  const [currency, setCurrency] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSave = !busy && CURRENCY_CODE.test(currency);

  async function save() {
    setError(null);
    setBusy(true);
    const result = await api.setCurrency(currency);
    setBusy(false);
    if (!result.ok) {
      setError(errorMessage(result.error));
      return;
    }
    router.replace("/spending" as Href);
  }

  return (
    <AuthScreen title="Pick your currency" text="The default accounts use it.">
      <Text style={[styles.label, { color: theme.ink }]}>{FIELD_LABEL}</Text>
      <TextInput
        accessibilityLabel={FIELD_LABEL}
        placeholder="EUR"
        placeholderTextColor={theme.accent}
        value={currency}
        onChangeText={(text) => setCurrency(text.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3))}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={3}
        returnKeyType="done"
        onSubmitEditing={() => {
          if (canSave) void save();
        }}
        style={[styles.input, { color: theme.ink, borderColor: theme.line }]}
      />
      <ErrorText message={error} />
      <AuthButton
        testID="setup-continue"
        label="Continue"
        disabled={!canSave}
        onPress={() => void save()}
      />
    </AuthScreen>
  );
}

const styles = StyleSheet.create({
  label: {
    fontSize: 15,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    marginBottom: 10,
  },
});
