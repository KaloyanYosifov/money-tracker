// The pure parts of the RFC 8252 loopback login of scripts/import-spending-tracker.ts.
// Node only: the app does not import this file.
import { createHash } from "node:crypto";

export const LOOPBACK_PORT = 18765;
export const LOOPBACK_REDIRECT_URI = `http://127.0.0.1:${LOOPBACK_PORT}/callback`;
export const LOOPBACK_CLIENT_ID = "money-tracker";

/** The S256 code challenge of a PKCE verifier (RFC 7636). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** The authorize URL of a code flow with PKCE and the loopback redirect URI. */
export function authorizeUrl(authorizationEndpoint: string, input: { codeChallenge: string; state: string }): string {
  const url = new URL(authorizationEndpoint);
  const params: Record<string, string> = {
    response_type: "code",
    client_id: LOOPBACK_CLIENT_ID,
    redirect_uri: LOOPBACK_REDIRECT_URI,
    scope: "openid email",
    code_challenge_method: "S256",
    code_challenge: input.codeChallenge,
    state: input.state,
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** Reads the code from the callback URL. Fails on an error parameter, a wrong state or no code. */
export function readCallback(url: URL, expectedState: string): { ok: true; code: string } | { ok: false; error: string } {
  const error = url.searchParams.get("error");
  if (error) {
    const description = url.searchParams.get("error_description");
    return { ok: false, error: description ? `${error}: ${description}` : error };
  }
  if (url.searchParams.get("state") !== expectedState) {
    return { ok: false, error: "the state of the callback is not the state of the request" };
  }
  const code = url.searchParams.get("code");
  if (!code) return { ok: false, error: "the callback has no code" };
  return { ok: true, code };
}

/** Reads `sub` from the JWT payload. The api checks the signature. */
export function accessTokenSubject(token: string): string | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const sub = (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: unknown }).sub;
    return typeof sub === "string" && sub !== "" ? sub : null;
  } catch {
    return null;
  }
}
