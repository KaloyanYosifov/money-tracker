import { createOidcClient } from "./oidc";

const ISSUER = "https://auth.test";
const REDIRECT_URI = "http://localhost:8081/auth/callback";

const DISCOVERY = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/oauth/token`,
  end_session_endpoint: `${ISSUER}/end_session`,
};

function base64url(value: string): string {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const USER_ID = "6f1c9a5e-0000-4000-8000-000000000001";
const ACCESS_TOKEN = [
  base64url(JSON.stringify({ alg: "EdDSA", kid: "k1" })),
  base64url(JSON.stringify({ iss: ISSUER, sub: USER_ID, email: "a@example.test" })),
  "signature",
].join(".");

function jsonResponse(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn(async (url: string) => {
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return jsonResponse(200, DISCOVERY);
    }
    return jsonResponse(200, { access_token: ACCESS_TOKEN, refresh_token: "rt-2", expires_in: 900 });
  });
});

function client() {
  return createOidcClient({ issuer: ISSUER, clientId: "money-tracker", redirectUri: REDIRECT_URI, fetch: fetchMock });
}

function tokenRequest(): { url: string; init: RequestInit; form: URLSearchParams } {
  const call = fetchMock.mock.calls.find(([url]) => url === DISCOVERY.token_endpoint);
  if (!call) {
    throw new Error("no token request");
  }
  const [url, init] = call as [string, RequestInit];
  return { url, init, form: new URLSearchParams(init.body as string) };
}

describe("discovery", () => {
  it("fetches the discovery document once and caches it", async () => {
    const oidc = client();
    await expect(oidc.discovery()).resolves.toEqual(DISCOVERY);
    await oidc.discovery();
    await oidc.authorizeUrl({ codeChallenge: "c", state: "s" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${ISSUER}/.well-known/openid-configuration`);
  });
});

describe("authorizeUrl", () => {
  it("builds the authorization request with PKCE", async () => {
    const url = new URL(await client().authorizeUrl({ codeChallenge: "challenge-1", state: "state-1" }));
    expect(`${url.origin}${url.pathname}`).toBe(DISCOVERY.authorization_endpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "money-tracker",
      redirect_uri: REDIRECT_URI,
      scope: "openid email offline_access",
      code_challenge_method: "S256",
      code_challenge: "challenge-1",
      state: "state-1",
    });
  });

  it("adds prompt=none for a silent login", async () => {
    const url = new URL(await client().authorizeUrl({ codeChallenge: "c", state: "s", prompt: "none" }));
    expect(url.searchParams.get("prompt")).toBe("none");
  });
});

describe("exchangeCode", () => {
  it("posts the code and verifier and returns the tokens with the user ID", async () => {
    const result = await client().exchangeCode("code-1", "verifier-1");

    expect(result).toEqual({
      ok: true,
      value: { access_token: ACCESS_TOKEN, refresh_token: "rt-2", expires_in: 900, user_id: USER_ID },
    });
    const { init, form } = tokenRequest();
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      code_verifier: "verifier-1",
      client_id: "money-tracker",
      redirect_uri: REDIRECT_URI,
    });
  });
});

describe("refresh", () => {
  it("posts the refresh token grant", async () => {
    const result = await client().refresh("rt-1");

    expect(result).toEqual({
      ok: true,
      value: { access_token: ACCESS_TOKEN, refresh_token: "rt-2", expires_in: 900, user_id: USER_ID },
    });
    const { form } = tokenRequest();
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("rt-1");
    expect(form.get("client_id")).toBe("money-tracker");
  });

  it("returns session_revoked for invalid_grant", async () => {
    const oidc = client();
    await oidc.discovery();
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: "invalid_grant" }));
    await expect(oidc.refresh("rt-1")).resolves.toEqual({ ok: false, error: "session_revoked" });
  });

  it("returns server for a 500", async () => {
    const oidc = client();
    await oidc.discovery();
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "server_error" }));
    await expect(oidc.refresh("rt-1")).resolves.toEqual({ ok: false, error: "server" });
  });

  it("returns network when fetch throws", async () => {
    const oidc = client();
    await oidc.discovery();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(oidc.refresh("rt-1")).resolves.toEqual({ ok: false, error: "network" });
  });
});

describe("endSessionUrl", () => {
  it("builds the end-session URL", async () => {
    const url = new URL(await client().endSessionUrl("http://localhost:8081/login"));
    expect(`${url.origin}${url.pathname}`).toBe(DISCOVERY.end_session_endpoint);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "money-tracker",
      post_logout_redirect_uri: "http://localhost:8081/login",
    });
  });
});
