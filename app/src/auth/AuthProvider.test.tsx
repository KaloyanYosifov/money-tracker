import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react-native";

import { AuthProvider, PENDING_LOGIN_KEY, useAuth, webSilentLogin, type AuthOidc } from "./AuthProvider";
import { RETURN_TO_KEY } from "./returnTo";
import type { AuthResult, TokenResponse } from "./oidc";

const mockStore: { refreshToken: string | null; lastUserId: string | null } = {
  refreshToken: null,
  lastUserId: null,
};

jest.mock("./tokenStore", () => ({
  getRefreshToken: async () => mockStore.refreshToken,
  setRefreshToken: async (token: string | null) => {
    mockStore.refreshToken = token;
  },
  getLastUserId: async () => mockStore.lastUserId,
  setLastUserId: async (id: string | null) => {
    mockStore.lastUserId = id;
  },
}));

jest.mock("../config", () => ({ getAuthIssuer: async () => "https://auth.example" }));

jest.mock("./oidc", () => ({
  createOidcClient: () => ({
    authorizeUrl: async ({ state }: { state: string }) => `https://auth.example/authorize?prompt=none&state=${state}`,
  }),
}));

jest.mock("expo-auth-session", () => ({
  AuthRequest: jest.fn(() => ({
    codeVerifier: "verifier-1",
    getAuthRequestConfigAsync: async () => ({ codeChallenge: "challenge-1", state: "state-1" }),
  })),
  makeRedirectUri: ({ path }: { path: string }) => `moneytracker://${path}`,
}));

const platform = jest.requireActual<typeof import("react-native")>("react-native").Platform;
const originalOS = platform.OS;

function tokens(userId: string, n: number): TokenResponse {
  return {
    access_token: `access-${userId}-${n}`,
    expires_in: 600,
    user_id: userId,
    refresh_token: `refresh-${userId}-${n}`,
  };
}

const END_SESSION_URL = "https://auth.example/end_session?client_id=money-tracker";

let clock: number;
let oidc: jest.Mocked<AuthOidc>;
let onUserChange: jest.Mock;
let onSessionRevoked: jest.Mock;
let silentLogin: jest.Mock;
let endSession: jest.Mock;

function setOnline(online: boolean) {
  // Node 24 has a read-only navigator.onLine getter, so an own property shadows it.
  Object.defineProperty(globalThis.navigator, "onLine", { value: online, configurable: true });
}

beforeEach(() => {
  clock = 1_000_000;
  oidc = {
    refresh: jest.fn(),
    endSessionUrl: jest.fn(async (_uri: string) => END_SESSION_URL),
  };
  onUserChange = jest.fn();
  onSessionRevoked = jest.fn();
  silentLogin = jest.fn(async () => {});
  endSession = jest.fn(async () => {});
  mockStore.refreshToken = null;
  mockStore.lastUserId = null;
});

afterEach(() => {
  platform.OS = originalOS;
  delete (globalThis.navigator as { onLine?: unknown }).onLine;
});

// A web page: window.location with a spy on assign, and sessionStorage.
const page = { assign: jest.fn(), store: new Map<string, string>() };
const pageGlobals: Record<"location" | "sessionStorage", PropertyDescriptor | undefined> = {
  location: undefined,
  sessionStorage: undefined,
};

beforeEach(() => {
  page.assign = jest.fn();
  page.store.clear();
  for (const key of Object.keys(pageGlobals) as (keyof typeof pageGlobals)[]) {
    pageGlobals[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  }
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { pathname: "/settings", search: "?tab=data", assign: (url: string) => page.assign(url) },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => page.store.get(key) ?? null,
      setItem: (key: string, value: string) => page.store.set(key, value),
      removeItem: (key: string) => page.store.delete(key),
    },
  });
});

afterEach(() => {
  for (const [key, descriptor] of Object.entries(pageGlobals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

async function renderAuth() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthProvider
      oidc={oidc}
      onUserChange={onUserChange}
      onSessionRevoked={onSessionRevoked}
      silentLogin={silentLogin}
      endSession={endSession}
      now={() => clock}
    >
      {children}
    </AuthProvider>
  );
  return renderHook(() => useAuth(), { wrapper });
}

async function signedIn() {
  mockStore.refreshToken = "refresh-user-1-0";
  mockStore.lastUserId = "user-1";
  oidc.refresh.mockResolvedValueOnce({ ok: true, value: tokens("user-1", 1) });
  const hook = await renderAuth();
  await waitFor(() => expect(hook.result.current.status).toBe("signedIn"));
  oidc.refresh.mockClear();
  return hook;
}

describe("start", () => {
  it("is loading, then signedIn when the refresh works", async () => {
    mockStore.refreshToken = "refresh-user-1-0";
    mockStore.lastUserId = "user-1";
    let resolve!: (r: AuthResult<TokenResponse>) => void;
    oidc.refresh.mockReturnValue(new Promise((r) => (resolve = r)));

    const { result } = await renderAuth();
    expect(result.current.status).toBe("loading");

    await act(async () => resolve({ ok: true, value: tokens("user-1", 1) }));
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    expect(result.current.userId).toBe("user-1");
    expect(oidc.refresh).toHaveBeenCalledWith("refresh-user-1-0");
    expect(mockStore.refreshToken).toBe("refresh-user-1-1");
  });

  it("is reauthRequired on native with no stored refresh token and a known last user", async () => {
    mockStore.lastUserId = "user-1";

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("reauthRequired"));
    expect(result.current.userId).toBe("user-1");
    expect(oidc.refresh).not.toHaveBeenCalled();
    expect(onSessionRevoked).not.toHaveBeenCalled();
  });

  it("clears the tokens, the last user and the local data on session_revoked", async () => {
    mockStore.refreshToken = "refresh-old";
    mockStore.lastUserId = "user-1";
    oidc.refresh.mockResolvedValue({ ok: false, error: "session_revoked" });
    onSessionRevoked.mockImplementation(async () => {
      // The tokens are gone before the data, so a crash here cannot resume the session.
      expect(mockStore.refreshToken).toBeNull();
    });

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedOut"));
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
    expect(result.current.userId).toBeNull();
    expect(mockStore.refreshToken).toBeNull();
    expect(mockStore.lastUserId).toBeNull();
  });

  it("is signedOut with no stored refresh token and no known user", async () => {
    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedOut"));
    expect(oidc.refresh).not.toHaveBeenCalled();
  });

  it("is signedIn with the last user when the refresh cannot reach the server", async () => {
    mockStore.refreshToken = "refresh-user-1-0";
    mockStore.lastUserId = "user-1";
    oidc.refresh.mockResolvedValue({ ok: false, error: "network" });

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    expect(result.current.userId).toBe("user-1");
    expect(mockStore.refreshToken).toBe("refresh-user-1-0");
  });

  it("on the web, calls silentLogin once with no token in memory, a last user and a network", async () => {
    platform.OS = "web";
    setOnline(true);
    mockStore.lastUserId = "user-1";

    const { result } = await renderAuth();
    await waitFor(() => expect(silentLogin).toHaveBeenCalledTimes(1));
    expect(oidc.refresh).not.toHaveBeenCalled();
    expect(result.current.status).toBe("loading");
  });

  it("on the web, does not call silentLogin offline and is signedIn with the last user", async () => {
    platform.OS = "web";
    setOnline(false);
    mockStore.lastUserId = "user-1";

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    expect(result.current.userId).toBe("user-1");
    expect(silentLogin).not.toHaveBeenCalled();
    expect(oidc.refresh).not.toHaveBeenCalled();
  });

  it("on the web, is signedOut with no token in memory and no known user", async () => {
    platform.OS = "web";
    setOnline(true);

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedOut"));
    expect(silentLogin).not.toHaveBeenCalled();
  });
});

describe("a web start on the local data", () => {
  let onlineHandlers: (() => void)[];

  beforeEach(() => {
    onlineHandlers = [];
    Object.assign(globalThis, {
      addEventListener: (type: string, handler: () => void) => {
        if (type === "online") onlineHandlers.push(handler);
      },
      removeEventListener: (type: string, handler: () => void) => {
        if (type === "online") onlineHandlers = onlineHandlers.filter((h) => h !== handler);
      },
    });
  });

  afterEach(async () => {
    // Unmount first, so the effect cleanup still finds removeEventListener.
    await cleanup();
    delete (globalThis as { addEventListener?: unknown }).addEventListener;
    delete (globalThis as { removeEventListener?: unknown }).removeEventListener;
  });

  it("stays signedIn when getAccessToken has no token after an offline start", async () => {
    platform.OS = "web";
    setOnline(false);
    mockStore.lastUserId = "user-1";

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    let token: string | null = "x";
    await act(async () => {
      token = await result.current.getAccessToken();
    });
    expect(token).toBeNull();
    expect(result.current.status).toBe("signedIn");
    expect(mockStore.lastUserId).toBe("user-1");
  });

  it("stays signedIn when getAccessToken has no token after the silent login failed", async () => {
    platform.OS = "web";
    setOnline(true);
    mockStore.lastUserId = "user-1";
    silentLogin.mockRejectedValueOnce(new Error("discovery failed"));

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    await act(async () => {
      await result.current.getAccessToken();
    });
    expect(result.current.status).toBe("signedIn");
  });

  it("does not leave the page when the network comes back, and stays on the local data", async () => {
    platform.OS = "web";
    setOnline(false);
    mockStore.lastUserId = "user-1";
    // The real silent login, which would send the window to the auth host.
    silentLogin = jest.fn(webSilentLogin);

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));

    setOnline(true);
    await act(async () => onlineHandlers.forEach((h) => h()));
    await act(async () => {});
    expect(page.assign).not.toHaveBeenCalled();
    expect(silentLogin).not.toHaveBeenCalled();
    expect(result.current.status).toBe("signedIn");
    expect(result.current.userId).toBe("user-1");
  });

  it("does not try the silent login on online after a normal sign-in", async () => {
    platform.OS = "web";
    setOnline(false);
    mockStore.lastUserId = "user-1";

    const { result } = await renderAuth();
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    await act(async () => result.current.signIn(tokens("user-1", 2)));

    await act(async () => onlineHandlers.forEach((h) => h()));
    expect(silentLogin).not.toHaveBeenCalled();
  });
});

describe("webSilentLogin", () => {
  it("saves the current path and search before it leaves the page", async () => {
    const { assign, store } = page;
    assign.mockImplementation(() => {
      // The page is gone after the redirect, so all saved values must be there now.
      expect(store.get(RETURN_TO_KEY)).toBe("/settings?tab=data");
      expect(store.has(PENDING_LOGIN_KEY)).toBe(true);
    });

    await webSilentLogin();

    expect(assign).toHaveBeenCalledWith("https://auth.example/authorize?prompt=none&state=state-1");
    expect(store.get(RETURN_TO_KEY)).toBe("/settings?tab=data");
    expect(JSON.parse(store.get(PENDING_LOGIN_KEY)!)).toEqual({ state: "state-1", codeVerifier: "verifier-1" });
  });
});

describe("getAccessToken", () => {
  it("returns the cached token until 60 seconds before exp", async () => {
    const { result } = await signedIn();

    clock += 539_000;
    expect(await result.current.getAccessToken()).toBe("access-user-1-1");
    expect(oidc.refresh).not.toHaveBeenCalled();

    clock += 1_000;
    oidc.refresh.mockResolvedValueOnce({ ok: true, value: tokens("user-1", 2) });
    let token: string | null = null;
    await act(async () => {
      token = await result.current.getAccessToken();
    });
    expect(token).toBe("access-user-1-2");
    expect(oidc.refresh).toHaveBeenCalledWith("refresh-user-1-1");
    expect(mockStore.refreshToken).toBe("refresh-user-1-2");
  });

  it("shares one refresh between two calls at the same time", async () => {
    const { result } = await signedIn();
    clock += 600_000;
    oidc.refresh.mockResolvedValueOnce({ ok: true, value: tokens("user-1", 2) });

    let tokensOut: (string | null)[] = [];
    await act(async () => {
      tokensOut = await Promise.all([result.current.getAccessToken(), result.current.getAccessToken()]);
    });
    expect(tokensOut).toEqual(["access-user-1-2", "access-user-1-2"]);
    expect(oidc.refresh).toHaveBeenCalledTimes(1);
  });

  it("signs out and clears the local data when the session was revoked", async () => {
    const { result } = await signedIn();
    clock += 600_000;
    oidc.refresh.mockResolvedValueOnce({ ok: false, error: "session_revoked" });

    let token: string | null = "x";
    await act(async () => {
      token = await result.current.getAccessToken();
    });
    expect(token).toBeNull();
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("signedOut");
    expect(mockStore.refreshToken).toBeNull();
    expect(mockStore.lastUserId).toBeNull();
  });

  it("signs out when the local data cannot be cleared on session_revoked", async () => {
    const { result } = await signedIn();
    clock += 600_000;
    oidc.refresh.mockResolvedValueOnce({ ok: false, error: "session_revoked" });
    onSessionRevoked.mockRejectedValueOnce(new Error("disk full"));

    let token: string | null = "x";
    await act(async () => {
      token = await result.current.getAccessToken();
    });
    expect(token).toBeNull();
    expect(result.current.status).toBe("signedOut");
    expect(mockStore.lastUserId).toBeNull();
  });

  it("keeps the local data and asks for a new login when the handler keeps unsynced changes", async () => {
    const { result } = await signedIn();
    clock += 600_000;
    oidc.refresh.mockResolvedValueOnce({ ok: false, error: "session_revoked" });
    onSessionRevoked.mockResolvedValueOnce(false);

    await act(async () => {
      await result.current.getAccessToken();
    });
    expect(result.current.status).toBe("reauthRequired");
    expect(result.current.userId).toBe("user-1");
    expect(mockStore.lastUserId).toBe("user-1");
  });
});

describe("refreshAccessToken", () => {
  it("refreshes even when the cached token is still valid", async () => {
    const { result } = await signedIn();

    oidc.refresh.mockResolvedValueOnce({ ok: true, value: tokens("user-1", 2) });
    let token: string | null = null;
    await act(async () => {
      token = await result.current.refreshAccessToken();
    });
    expect(token).toBe("access-user-1-2");
    expect(oidc.refresh).toHaveBeenLastCalledWith("refresh-user-1-1");
  });
});

describe("signIn", () => {
  async function reauthRequired() {
    mockStore.lastUserId = "user-1";
    const hook = await renderAuth();
    await waitFor(() => expect(hook.result.current.status).toBe("reauthRequired"));
    return hook;
  }

  it("fires onUserChange before it publishes a different user", async () => {
    const { result } = await reauthRequired();

    const seen: { status: string; userId: string | null }[] = [];
    onUserChange.mockImplementation(async () => {
      seen.push({ status: result.current.status, userId: result.current.userId });
    });

    await act(async () => result.current.signIn(tokens("user-2", 1)));

    expect(onUserChange).toHaveBeenCalledWith("user-2", "user-1");
    expect(seen).toEqual([{ status: "reauthRequired", userId: "user-1" }]);
    expect(result.current.status).toBe("signedIn");
    expect(result.current.userId).toBe("user-2");
    expect(mockStore.lastUserId).toBe("user-2");
    expect(mockStore.refreshToken).toBe("refresh-user-2-1");
    expect(await result.current.getAccessToken()).toBe("access-user-2-1");
  });

  it("does not fire onUserChange when the same user signs in again", async () => {
    const { result } = await reauthRequired();

    await act(async () => result.current.signIn(tokens("user-1", 2)));

    expect(onUserChange).not.toHaveBeenCalled();
    expect(result.current.status).toBe("signedIn");
  });
});

describe("signOut", () => {
  it("clears the tokens and the last user, then calls endSession with the end-session URL", async () => {
    const { result } = await signedIn();
    endSession.mockImplementation(async () => {
      expect(mockStore.refreshToken).toBeNull();
      expect(mockStore.lastUserId).toBeNull();
    });

    await act(async () => result.current.signOut());

    expect(result.current.status).toBe("signedOut");
    expect(result.current.userId).toBeNull();
    expect(mockStore.refreshToken).toBeNull();
    expect(mockStore.lastUserId).toBeNull();
    expect(oidc.endSessionUrl).toHaveBeenCalledWith("moneytracker://login");
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(endSession).toHaveBeenCalledWith(END_SESSION_URL);
  });

  it("signs out locally when the end-session URL cannot be had", async () => {
    const { result } = await signedIn();
    oidc.endSessionUrl.mockRejectedValueOnce(new Error("discovery failed"));

    await act(async () => result.current.signOut());

    expect(result.current.status).toBe("signedOut");
    expect(mockStore.lastUserId).toBeNull();
    expect(endSession).not.toHaveBeenCalled();
  });

  it("does not return the old access token after signOut", async () => {
    const { result } = await signedIn();

    await act(async () => result.current.signOut());

    expect(await result.current.getAccessToken()).toBeNull();
  });
});

describe("a refresh that is in flight during signIn or signOut", () => {
  it("does not sign the user in again after signOut", async () => {
    const { result } = await signedIn();

    let resolve!: (r: AuthResult<TokenResponse>) => void;
    oidc.refresh.mockReturnValueOnce(new Promise((r) => (resolve = r)));

    let pending!: Promise<string | null>;
    await act(async () => {
      pending = result.current.refreshAccessToken();
    });
    await act(async () => result.current.signOut());
    await act(async () => {
      resolve({ ok: true, value: tokens("user-1", 2) });
      await pending;
    });

    expect(result.current.status).toBe("signedOut");
    expect(mockStore.refreshToken).toBeNull();
    expect(mockStore.lastUserId).toBeNull();
  });

  it("does not drop the new login when the old refresh token is revoked late", async () => {
    const { result } = await signedIn();

    let resolve!: (r: AuthResult<TokenResponse>) => void;
    oidc.refresh.mockReturnValueOnce(new Promise((r) => (resolve = r)));

    let pending!: Promise<string | null>;
    await act(async () => {
      pending = result.current.refreshAccessToken();
    });
    await act(async () => result.current.signIn(tokens("user-1", 5)));
    await act(async () => {
      resolve({ ok: false, error: "session_revoked" });
      await pending;
    });

    expect(onSessionRevoked).not.toHaveBeenCalled();
    expect(result.current.status).toBe("signedIn");
    expect(mockStore.refreshToken).toBe("refresh-user-1-5");
    expect(await result.current.getAccessToken()).toBe("access-user-1-5");
  });
});
