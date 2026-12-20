import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import { AuthRequest, makeRedirectUri } from "expo-auth-session";
import * as WebBrowser from "expo-web-browser";

import { getAuthIssuer } from "../config";
import { createOidcClient, type AuthResult, type OidcClient, type TokenResponse } from "./oidc";
import { saveReturnTo } from "./returnTo";
import * as tokenStore from "./tokenStore";

export type AuthStatus = "loading" | "signedOut" | "signedIn" | "reauthRequired";

export interface AuthContextValue {
  status: AuthStatus;
  /** The signed-in user, or the last known user in reauthRequired. */
  userId: string | null;
  /** Returns a valid access token, or null if none can be had now. */
  getAccessToken(): Promise<string | null>;
  /** Gets a new access token even if the cached one is still valid. Null if the refresh failed. */
  refreshAccessToken(): Promise<string | null>;
  /** Stores the token response of a finished login. */
  signIn(tokens: TokenResponse): Promise<void>;
  /** Clears the local session, then tries to end the session on the auth service. */
  signOut(): Promise<void>;
}

/** Called with the new and the previous user ID, before the new user is published. */
export type UserChangeHandler = (nextUserId: string, previousUserId: string | null) => void | Promise<void>;

/**
 * Called when the server rejects the refresh token, before the user is signed out.
 * Return false to keep the local data: the user then logs in again instead.
 */
export type SessionRevokedHandler = () => void | boolean | Promise<void | boolean>;

/** The part of the OIDC client that the provider uses. */
export type AuthOidc = Pick<OidcClient, "refresh" | "endSessionUrl">;

export const OIDC_CLIENT_ID = "money-tracker";
export const OIDC_SCOPES = ["openid", "email", "offline_access"];
/** The web callback reads the PKCE verifier and the state of a silent login from sessionStorage. */
export const PENDING_LOGIN_KEY = "auth_pending_login";

export function callbackUri(): string {
  return makeRedirectUri({ scheme: "moneytracker", path: "auth/callback" });
}

function postLogoutUri(): string {
  return makeRedirectUri({ scheme: "moneytracker", path: "login" });
}

let appClient: Promise<OidcClient> | null = null;

/** The OIDC client of the app, built from the configured issuer. */
export function getOidcClient(): Promise<OidcClient> {
  appClient ??= getAuthIssuer().then((issuer) => {
    if (!issuer) {
      appClient = null;
      throw new Error("no auth issuer configured");
    }
    return createOidcClient({ issuer, clientId: OIDC_CLIENT_ID, redirectUri: callbackUri() });
  });
  return appClient;
}

const appOidc: AuthOidc = {
  async refresh(refreshToken): Promise<AuthResult<TokenResponse>> {
    let client: OidcClient;
    try {
      client = await getOidcClient();
    } catch {
      return { ok: false, error: "network" };
    }
    return client.refresh(refreshToken);
  },
  async endSessionUrl(postLogoutRedirectUri) {
    return (await getOidcClient()).endSessionUrl(postLogoutRedirectUri);
  },
};

/**
 * Sends the window to the authorize URL with prompt=none. The auth service sends it back to the callback,
 * which opens the saved path again.
 */
export async function webSilentLogin(): Promise<void> {
  const client = await getOidcClient();
  const request = new AuthRequest({ clientId: OIDC_CLIENT_ID, redirectUri: callbackUri(), scopes: OIDC_SCOPES, usePKCE: true });
  const { codeChallenge, state } = await request.getAuthRequestConfigAsync();
  if (!codeChallenge || !state) {
    throw new Error("no PKCE challenge");
  }
  const url = await client.authorizeUrl({ codeChallenge, state, prompt: "none" });
  sessionStorage.setItem(PENDING_LOGIN_KEY, JSON.stringify({ state, codeVerifier: request.codeVerifier }));
  saveReturnTo(window.location);
  window.location.assign(url);
}

/** Opens the end-session URL, so the session cookie of the auth host goes too. */
async function openEndSession(url: string): Promise<void> {
  if (Platform.OS === "web") {
    window.location.assign(url);
    return;
  }
  await WebBrowser.openAuthSessionAsync(url, postLogoutUri());
}

function onCallbackRoute(): boolean {
  return typeof window !== "undefined" && window.location?.pathname === "/auth/callback";
}

const REFRESH_MARGIN_MS = 60_000;

type RefreshOutcome = { kind: "ok"; tokens: TokenResponse } | { kind: "invalid" } | { kind: "failed" };

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  oidc = appOidc,
  onUserChange,
  onSessionRevoked,
  silentLogin = webSilentLogin,
  endSession = openEndSession,
  now = Date.now,
}: {
  children: ReactNode;
  oidc?: AuthOidc;
  onUserChange?: UserChangeHandler;
  onSessionRevoked?: SessionRevokedHandler;
  /** Web only: starts a login with prompt=none when the page loads without a token in memory. Only on a page load. */
  silentLogin?: () => Promise<void>;
  /** Gets the end-session URL of the auth service after signOut. */
  endSession?: (url: string) => Promise<void>;
  now?: () => number;
}) {
  const [state, setState] = useState<{ status: AuthStatus; userId: string | null }>({
    status: "loading",
    userId: null,
  });
  const access = useRef<{ token: string; expiresAt: number } | null>(null);
  const inflight = useRef<Promise<RefreshOutcome> | null>(null);
  // Web only: the app runs on the local data with no refresh token, after an offline start or a failed silent login.
  const localOnly = useRef(false);
  // signIn and signOut bump it, so a refresh that was in flight cannot overwrite their result.
  const epoch = useRef(0);
  // Props in refs keep the callbacks stable, so inline props do not restart the effect.
  const props = useRef({ oidc, onUserChange, onSessionRevoked, silentLogin, endSession, now });
  useLayoutEffect(() => {
    props.current = { oidc, onUserChange, onSessionRevoked, silentLogin, endSession, now };
  });

  const keepTokens = useCallback(async (tokens: TokenResponse) => {
    await tokenStore.setRefreshToken(tokens.refresh_token);
    await tokenStore.setLastUserId(tokens.user_id);
    localOnly.current = false;
    access.current = { token: tokens.access_token, expiresAt: props.current.now() + tokens.expires_in * 1000 };
  }, []);

  const refresh = useCallback((): Promise<RefreshOutcome> => {
    if (inflight.current) {
      return inflight.current;
    }
    const run = async (): Promise<RefreshOutcome> => {
      const started = epoch.current;
      const stored = await tokenStore.getRefreshToken();
      if (stored === null && localOnly.current) {
        // No token yet is not a rejected session. The silent login leaves the page, so it runs only on the
        // next page load, not when the network comes back: the user can have unsaved input on this page.
        return { kind: "failed" };
      }
      const result: AuthResult<TokenResponse> | { ok: false; error: "refresh_invalid" } =
        stored === null ? { ok: false, error: "refresh_invalid" } : await props.current.oidc.refresh(stored);
      if (epoch.current !== started) {
        return { kind: "invalid" };
      }

      if (result.ok) {
        await keepTokens(result.value);
        if (epoch.current !== started) {
          return { kind: "invalid" };
        }
        setState({ status: "signedIn", userId: result.value.user_id });
        return { kind: "ok", tokens: result.value };
      }
      if (result.error === "refresh_invalid") {
        access.current = null;
        await tokenStore.setRefreshToken(null);
        const last = await tokenStore.getLastUserId();
        if (epoch.current === started) setState({ status: last ? "reauthRequired" : "signedOut", userId: last });
        return { kind: "invalid" };
      }
      if (result.error === "session_revoked") {
        // A lost device or a revoke on the auth service: the local data goes too.
        // The auth service sends the same error for an expired token, so the handler can keep unsynced data.
        access.current = null;
        await tokenStore.setRefreshToken(null);
        let cleared = true;
        try {
          cleared = (await props.current.onSessionRevoked?.()) !== false;
        } catch {
          // The session is gone even if the local data could not be cleared.
        }
        if (epoch.current !== started) {
          return { kind: "invalid" };
        }
        if (!cleared) {
          const last = await tokenStore.getLastUserId();
          if (epoch.current === started) setState({ status: last ? "reauthRequired" : "signedOut", userId: last });
          return { kind: "invalid" };
        }
        await tokenStore.setLastUserId(null);
        if (epoch.current === started) setState({ status: "signedOut", userId: null });
        return { kind: "invalid" };
      }
      return { kind: "failed" };
    };
    inflight.current = run().finally(() => {
      inflight.current = null;
    });
    return inflight.current;
  }, [keepTokens]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // The web keeps the refresh token in memory only, so a page load has none.
      if (Platform.OS === "web" && !onCallbackRoute() && (await tokenStore.getRefreshToken()) === null) {
        const last = await tokenStore.getLastUserId();
        if (last) {
          if (globalThis.navigator?.onLine) {
            try {
              await props.current.silentLogin();
              return;
            } catch {
              // Continue with the local data, as on an offline start.
            }
          }
          if (!cancelled) {
            localOnly.current = true;
            setState({ status: "signedIn", userId: last });
          }
          return;
        }
      }
      const outcome = await refresh();
      if (outcome.kind !== "failed" || cancelled) {
        return;
      }
      // Offline start: a known user keeps using the local data.
      const last = await tokenStore.getLastUserId();
      setState({ status: last ? "signedIn" : "signedOut", userId: last });
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    const current = access.current;
    if (current && props.current.now() < current.expiresAt - REFRESH_MARGIN_MS) {
      return current.token;
    }
    const outcome = await refresh();
    return outcome.kind === "ok" ? outcome.tokens.access_token : null;
  }, [refresh]);

  const refreshAccessToken = useCallback(async (): Promise<string | null> => {
    const outcome = await refresh();
    return outcome.kind === "ok" ? outcome.tokens.access_token : null;
  }, [refresh]);

  const signIn = useCallback(
    async (tokens: TokenResponse) => {
      epoch.current += 1;
      const previous = await tokenStore.getLastUserId();
      if (previous !== tokens.user_id) {
        await props.current.onUserChange?.(tokens.user_id, previous);
      }
      epoch.current += 1;
      await keepTokens(tokens);
      setState({ status: "signedIn", userId: tokens.user_id });
    },
    [keepTokens],
  );

  const signOut = useCallback(async () => {
    epoch.current += 1;
    access.current = null;
    localOnly.current = false;
    await tokenStore.setRefreshToken(null);
    await tokenStore.setLastUserId(null);
    setState({ status: "signedOut", userId: null });
    const { oidc: client, endSession: end } = props.current;
    try {
      await end(await client.endSessionUrl(postLogoutUri()));
    } catch {
      // The local logout is done. The auth host session stays until it expires.
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, getAccessToken, refreshAccessToken, signIn, signOut }),
    [state, getAccessToken, refreshAccessToken, signIn, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error("useAuth needs an AuthProvider");
  }
  return value;
}
