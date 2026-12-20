import { createElement, useEffect, type ComponentProps, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { AuthProvider, useAuth, type AuthOidc } from "../auth/AuthProvider";
import type { AuthResult, TokenResponse } from "../auth/oidc";
import { clearOnUserChange, clearUnlessPending, logout, resetLocalData, unsyncedMessage, type SessionDb } from "./session";

const mockStore: { refreshToken: string | null; lastUserId: string | null } = {
  refreshToken: null,
  lastUserId: null,
};

jest.mock("../auth/tokenStore", () => ({
  getRefreshToken: async () => mockStore.refreshToken,
  setRefreshToken: async (value: string | null) => {
    mockStore.refreshToken = value;
  },
  getLastUserId: async () => mockStore.lastUserId,
  setLastUserId: async (id: string | null) => {
    mockStore.lastUserId = id;
  },
}));

jest.mock("expo-auth-session", () => ({
  AuthRequest: jest.fn(),
  makeRedirectUri: ({ path }: { path: string }) => `moneytracker://${path}`,
}));

const END_SESSION_URL ="https://auth.example.com/end_session";

// The wrappers pass children as the third createElement argument, so children is optional here.
const Provider = AuthProvider as (
  props: Omit<ComponentProps<typeof AuthProvider>, "children"> & { children?: ReactNode },
) => ReactNode;

let calls: string[];

function fakeDb(pending: number): SessionDb & { disconnectAndClear: jest.Mock } {
  return {
    getOptional: jest.fn(async () => ({ n: pending })) as SessionDb["getOptional"],
    disconnectAndClear: jest.fn(async () => {
      calls.push("disconnectAndClear");
    }),
  };
}

function fakeOidc(): jest.Mocked<AuthOidc> {
  return {
    refresh: jest.fn(async (_value: string): Promise<AuthResult<TokenResponse>> => ({ ok: false, error: "server" })),
    endSessionUrl: jest.fn(async (_uri: string) => END_SESSION_URL),
  };
}

beforeEach(() => {
  calls = [];
  mockStore.refreshToken = null;
  mockStore.lastUserId = null;
});

describe("unsyncedMessage", () => {
  it("names the number of changes", () => {
    expect(unsyncedMessage(2)).toBe("2 changes are not synced yet and will be lost");
    expect(unsyncedMessage(1)).toBe("1 change is not synced yet and will be lost");
  });
});

describe("logout", () => {
  it("clears the tokens and the database, then ends the session on the auth service", async () => {
    mockStore.refreshToken = "refresh-1";
    mockStore.lastUserId = "user-1";
    const oidc = fakeOidc();
    oidc.refresh.mockResolvedValue({
      ok: true,
      value: { access_token: "a", expires_in: 600, user_id: "user-1", refresh_token: "refresh-2" },
    });
    const endSession = jest.fn(async (_url: string) => {
      calls.push("endSession");
    });
    const { result } = await renderHook(() => useAuth(), {
      wrapper: ({ children }: { children: ReactNode }) => createElement(Provider, { oidc, endSession }, children),
    });
    await waitFor(() => expect(result.current.status).toBe("signedIn"));
    const db = fakeDb(0);
    const confirm = jest.fn(async () => true);

    let done = false;
    await act(async () => {
      done = await logout({ db, signOut: result.current.signOut, confirm });
    });

    expect(done).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(calls).toEqual(["disconnectAndClear", "endSession"]);
    expect(endSession).toHaveBeenCalledWith(END_SESSION_URL);
    expect(mockStore.refreshToken).toBeNull();
    expect(mockStore.lastUserId).toBeNull();
    expect(result.current.status).toBe("signedOut");
  });

  it("asks first when the upload queue is not empty", async () => {
    const db = fakeDb(2);
    const signOut = jest.fn(async () => {});
    const confirm = jest.fn(async () => true);

    await logout({ db, signOut, confirm });

    expect(confirm).toHaveBeenCalledWith("2 changes are not synced yet and will be lost", "Log out");
    expect(signOut).toHaveBeenCalled();
    expect(db.disconnectAndClear).toHaveBeenCalled();
  });

  it("does nothing when the user cancels", async () => {
    const db = fakeDb(2);
    const signOut = jest.fn(async () => {});

    const done = await logout({ db, signOut, confirm: async () => false });

    expect(done).toBe(false);
    expect(signOut).not.toHaveBeenCalled();
    expect(db.disconnectAndClear).not.toHaveBeenCalled();
  });
});

describe("clearOnUserChange", () => {
  it("clears the database before the app connects as the new user", async () => {
    mockStore.lastUserId = "user-1";
    const oidc = fakeOidc();
    const db = fakeDb(0);

    function Connect({ children }: { children: ReactNode }) {
      const { status } = useAuth();
      useEffect(() => {
        if (status === "signedIn") calls.push("connect");
      }, [status]);
      return children;
    }
    const { result } = await renderHook(() => useAuth(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(Provider, { oidc, onUserChange: clearOnUserChange(db) }, createElement(Connect, null, children)),
    });
    await waitFor(() => expect(result.current.status).toBe("reauthRequired"));

    await act(() => result.current.signIn({ access_token: "a", expires_in: 600, user_id: "user-2", refresh_token: "r" }));

    expect(calls).toEqual(["disconnectAndClear", "connect"]);
  });
});

describe("clearUnlessPending", () => {
  it("clears the local data when nothing waits for upload", async () => {
    const db = fakeDb(0);
    await expect(clearUnlessPending(db)()).resolves.toBe(true);
    expect(db.disconnectAndClear).toHaveBeenCalledTimes(1);
  });

  it("keeps the local data while changes wait for upload", async () => {
    const db = fakeDb(2);
    await expect(clearUnlessPending(db)()).resolves.toBe(false);
    expect(db.disconnectAndClear).not.toHaveBeenCalled();
  });
});

describe("resetLocalData", () => {
  it("clears and reconnects without a question when nothing is pending", async () => {
    const db = fakeDb(0);
    const connect = jest.fn(async () => {
      calls.push("connect");
    });
    const confirm = jest.fn(async () => true);

    expect(await resetLocalData({ db, connect, confirm })).toBe(true);

    expect(confirm).not.toHaveBeenCalled();
    expect(calls).toEqual(["disconnectAndClear", "connect"]);
  });

  it("asks first when changes are pending, and stops on cancel", async () => {
    const db = fakeDb(1);
    const connect = jest.fn(async () => {});
    const confirm = jest.fn(async () => false);

    expect(await resetLocalData({ db, connect, confirm })).toBe(false);

    expect(confirm).toHaveBeenCalledWith("1 change is not synced yet and will be lost", "Reset");
    expect(db.disconnectAndClear).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});
