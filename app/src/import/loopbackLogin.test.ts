import { createHash } from "node:crypto";

import { accessTokenSubject, authorizeUrl, LOOPBACK_REDIRECT_URI, pkceChallenge, readCallback } from "./loopbackLogin";

function base64url(value: string): string {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("pkceChallenge", () => {
  it("is the base64url SHA-256 of the verifier, as in RFC 7636 appendix B", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("has no padding", () => {
    const challenge = pkceChallenge("abc");
    expect(challenge).toBe(createHash("sha256").update("abc").digest("base64url"));
    expect(challenge).not.toContain("=");
  });
});

describe("authorizeUrl", () => {
  it("adds the code flow parameters to the authorization endpoint", () => {
    const url = new URL(authorizeUrl("https://auth.test/authorize?x=1", { codeChallenge: "ch", state: "st" }));
    expect(url.origin + url.pathname).toBe("https://auth.test/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      x: "1",
      response_type: "code",
      client_id: "money-tracker",
      redirect_uri: "http://127.0.0.1:18765/callback",
      scope: "openid email",
      code_challenge_method: "S256",
      code_challenge: "ch",
      state: "st",
    });
  });

  it("uses the loopback redirect URI", () => {
    expect(LOOPBACK_REDIRECT_URI).toBe("http://127.0.0.1:18765/callback");
  });
});

describe("readCallback", () => {
  const callback = (query: string) => new URL(`http://127.0.0.1:18765/callback?${query}`);

  it("returns the code when the state matches", () => {
    expect(readCallback(callback("code=c1&state=st"), "st")).toEqual({ ok: true, code: "c1" });
  });

  it("fails on a wrong state", () => {
    expect(readCallback(callback("code=c1&state=other"), "st")).toEqual({ ok: false, error: expect.stringMatching(/state/) });
  });

  it("fails on a missing state", () => {
    expect(readCallback(callback("code=c1"), "st")).toEqual({ ok: false, error: expect.stringMatching(/state/) });
  });

  it("fails with the error and its description", () => {
    expect(readCallback(callback("error=access_denied&error_description=no+way&state=st"), "st")).toEqual({
      ok: false,
      error: "access_denied: no way",
    });
  });

  it("fails when there is no code", () => {
    expect(readCallback(callback("state=st"), "st")).toEqual({ ok: false, error: expect.stringMatching(/code/) });
  });
});

describe("accessTokenSubject", () => {
  it("reads sub from the payload", () => {
    const token = [base64url("{}"), base64url(JSON.stringify({ sub: "user-1" })), "sig"].join(".");
    expect(accessTokenSubject(token)).toBe("user-1");
  });

  it("is null for a token that is not a JWT or has no sub", () => {
    expect(accessTokenSubject("opaque")).toBeNull();
    expect(accessTokenSubject([base64url("{}"), base64url("{}"), "sig"].join("."))).toBeNull();
  });
});
