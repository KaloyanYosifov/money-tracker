export type AuthError = "session_revoked" | "network" | "server";

export type AuthResult<T> = { ok: true; value: T } | { ok: false; error: AuthError };

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  /** The `sub` of the access token. */
  user_id: string;
}

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  end_session_endpoint: string;
}

export interface OidcClient {
  discovery(): Promise<Discovery>;
  authorizeUrl(input: { codeChallenge: string; state: string; prompt?: "none" }): Promise<string>;
  exchangeCode(code: string, codeVerifier: string): Promise<AuthResult<TokenResponse>>;
  refresh(refreshToken: string): Promise<AuthResult<TokenResponse>>;
  endSessionUrl(postLogoutRedirectUri: string): Promise<string>;
}

export interface OidcClientOptions {
  issuer: string;
  clientId: string;
  redirectUri: string;
  fetch?: typeof fetch;
}

/** Reads `sub` from the JWT payload. The api and PowerSync check the signature, so the app does not. */
function subject(accessToken: string): string | null {
  const payload = accessToken.split(".")[1];
  if (!payload) {
    return null;
  }
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const sub = (JSON.parse(atob(padded)) as { sub?: unknown }).sub;
    return typeof sub === "string" && sub !== "" ? sub : null;
  } catch {
    return null;
  }
}

function withParams(endpoint: string, params: Record<string, string>): string {
  const url = new URL(endpoint);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function createOidcClient(options: OidcClientOptions): OidcClient {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const issuer = options.issuer.replace(/\/+$/, "");
  let cached: Promise<Discovery> | null = null;

  function discovery(): Promise<Discovery> {
    cached ??= doFetch(`${issuer}/.well-known/openid-configuration`)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`discovery failed: ${res.status}`);
        }
        return (await res.json()) as Discovery;
      })
      .catch((err: unknown) => {
        // Try again on the next call.
        cached = null;
        throw err;
      });
    return cached;
  }

  async function tokenRequest(params: Record<string, string>): Promise<AuthResult<TokenResponse>> {
    let res: Response;
    try {
      const { token_endpoint } = await discovery();
      res = await doFetch(token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...params, client_id: options.clientId }).toString(),
      });
    } catch {
      return { ok: false, error: "network" };
    }

    let data: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; error?: unknown };
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: "server" };
    }
    if (!res.ok) {
      return { ok: false, error: res.status === 400 && data?.error === "invalid_grant" ? "session_revoked" : "server" };
    }
    const { access_token, refresh_token, expires_in } = data;
    if (typeof access_token !== "string" || typeof refresh_token !== "string" || typeof expires_in !== "number") {
      return { ok: false, error: "server" };
    }
    const userId = subject(access_token);
    if (!userId) {
      return { ok: false, error: "server" };
    }
    return { ok: true, value: { access_token, refresh_token, expires_in, user_id: userId } };
  }

  return {
    discovery,
    async authorizeUrl({ codeChallenge, state, prompt }) {
      const { authorization_endpoint } = await discovery();
      return withParams(authorization_endpoint, {
        response_type: "code",
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        scope: "openid email offline_access",
        code_challenge_method: "S256",
        code_challenge: codeChallenge,
        state,
        ...(prompt ? { prompt } : {}),
      });
    },
    exchangeCode: (code, codeVerifier) =>
      tokenRequest({
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: options.redirectUri,
      }),
    refresh: (refreshToken) => tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }),
    async endSessionUrl(postLogoutRedirectUri) {
      const { end_session_endpoint } = await discovery();
      return withParams(end_session_endpoint, {
        client_id: options.clientId,
        post_logout_redirect_uri: postLogoutRedirectUri,
      });
    },
  };
}
