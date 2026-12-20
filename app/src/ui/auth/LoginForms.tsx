import { useAuthRequest, type DiscoveryDocument } from "expo-auth-session";
import { useEffect, useState } from "react";

import { callbackUri, getOidcClient, OIDC_CLIENT_ID, OIDC_SCOPES, useAuth } from "../../auth/AuthProvider";
import { AuthButton, AuthScreen, authErrorMessage, ErrorText } from "./AuthUI";

export const SIGN_IN_FAILED = "Could not finish the login. Try again.";

// The e2e build sets it: Maestro cannot tap the iOS "wants to use ... to Sign In" alert, and an ephemeral session has none.
const PREFER_EPHEMERAL_SESSION = process.env.EXPO_PUBLIC_AUTH_EPHEMERAL === "1";

/** Opens the login page of the auth service, then exchanges the code and signs in. */
function useOidcLogin() {
  const { signIn } = useAuth();
  const [discovery, setDiscovery] = useState<DiscoveryDocument | null>(null);
  const [discoveryTry, setDiscoveryTry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getOidcClient()
      .then((client) => client.discovery())
      .then((document) => {
        if (!alive) return;
        setDiscovery({
          authorizationEndpoint: document.authorization_endpoint,
          tokenEndpoint: document.token_endpoint,
          endSessionEndpoint: document.end_session_endpoint,
        });
      })
      .catch(() => {
        if (alive) setError(authErrorMessage("network"));
      });
    return () => {
      alive = false;
    };
  }, [discoveryTry]);

  const [request, , promptAsync] = useAuthRequest(
    { clientId: OIDC_CLIENT_ID, scopes: OIDC_SCOPES, redirectUri: callbackUri(), usePKCE: true },
    discovery,
  );

  async function logIn() {
    setError(null);
    if (!request) {
      // The discovery failed. A press tries again.
      setDiscoveryTry((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const result = await promptAsync({ preferEphemeralSession: PREFER_EPHEMERAL_SESSION });
      if (result.type === "error") {
        setError(authErrorMessage("server"));
        return;
      }
      if (result.type !== "success" || !result.params.code || !request.codeVerifier) {
        return;
      }
      const tokens = await (await getOidcClient()).exchangeCode(result.params.code, request.codeVerifier);
      if (!tokens.ok) {
        setError(authErrorMessage(tokens.error));
        return;
      }
      await signIn(tokens.value).catch(() => setError(SIGN_IN_FAILED));
    } catch {
      setError(authErrorMessage("network"));
    } finally {
      setBusy(false);
    }
  }

  return { ready: request !== null || error !== null, busy, error, logIn };
}

export function LoginButton({ label }: { label: string }) {
  const { ready, busy, error, logIn } = useOidcLogin();
  return (
    <>
      <ErrorText message={error} />
      <AuthButton testID="login-submit" label={label} disabled={!ready || busy} onPress={() => void logIn()} />
    </>
  );
}

/** The login for the modal over the app in reauthRequired. */
export function ReauthLogin() {
  return (
    <AuthScreen title="Log in again" text="Your session has ended. Log in to sync your changes.">
      <LoginButton label="Log in again" />
    </AuthScreen>
  );
}
