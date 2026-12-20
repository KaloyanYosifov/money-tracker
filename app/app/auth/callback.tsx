import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef } from "react";
import { ActivityIndicator } from "react-native";

import { getOidcClient, PENDING_LOGIN_KEY, useAuth } from "../../src/auth/AuthProvider";
import { takeReturnTo } from "../../src/auth/returnTo";
import { AuthScreen } from "../../src/ui/auth/AuthUI";

/** Reads and removes the state and the PKCE verifier that the silent login stored. */
function takePendingLogin(): { state: string; codeVerifier: string } | null {
  if (typeof sessionStorage === "undefined") return null;
  const raw = sessionStorage.getItem(PENDING_LOGIN_KEY);
  sessionStorage.removeItem(PENDING_LOGIN_KEY);
  try {
    const pending = raw ? (JSON.parse(raw) as { state?: unknown; codeVerifier?: unknown }) : null;
    return typeof pending?.state === "string" && typeof pending.codeVerifier === "string"
      ? { state: pending.state, codeVerifier: pending.codeVerifier }
      : null;
  } catch {
    return null;
  }
}

/** The web redirect target of the auth service. */
export default function AuthCallback() {
  const { code, state, error } = useLocalSearchParams<{ code?: string; state?: string; error?: string }>();
  const { signIn } = useAuth();
  const router = useRouter();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // In the popup of the Log in button, the opener gets the URL and does the exchange.
    if (WebBrowser.maybeCompleteAuthSession().type === "success") return;

    const pending = takePendingLogin();
    const returnTo = takeReturnTo();
    const toLogin = () => router.replace("/login" as Href);
    if (error || !code || !pending || pending.state !== state) {
      toLogin();
      return;
    }
    void (async () => {
      const result = await (await getOidcClient()).exchangeCode(code, pending.codeVerifier);
      if (!result.ok) {
        toLogin();
        return;
      }
      await signIn(result.value);
      router.replace(returnTo as Href);
    })().catch(toLogin);
  }, [code, state, error, signIn, router]);

  return (
    <AuthScreen title="Logging in">
      <ActivityIndicator />
    </AuthScreen>
  );
}
