import { Slot } from "expo-router";
import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";
import { Pressable, Text } from "react-native";

import type { AuthStatus } from "../../src/auth/AuthProvider";
import type { TokenResponse } from "../../src/auth/oidc";
import { useSessionActions } from "../../src/data/session";
import RootLayout from "../_layout";
import AuthCallback from "../auth/callback";
import Index from "../index";
import Login from "./login";

const mockAuth = {
  status: "signedOut" as AuthStatus,
  userId: null as string | null,
  getAccessToken: jest.fn(async () => "access"),
  refreshAccessToken: jest.fn(async () => "access"),
  signIn: jest.fn(async () => {}),
  signOut: jest.fn(async () => {}),
};

const mockClient = {
  discovery: jest.fn(async () => ({
    issuer: "https://auth.example.com",
    authorization_endpoint: "https://auth.example.com/authorize",
    token_endpoint: "https://auth.example.com/oauth/token",
    end_session_endpoint: "https://auth.example.com/end_session",
  })),
  exchangeCode: jest.fn(),
};

jest.mock("../../src/auth/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => mockAuth,
  getOidcClient: async () => mockClient,
  callbackUri: () => "moneytracker://auth/callback",
  OIDC_CLIENT_ID: "money-tracker",
  OIDC_SCOPES: ["openid", "email", "offline_access"],
  PENDING_LOGIN_KEY: "auth_pending_login",
}));

const mockRequest = { codeVerifier: "verifier-1" };
const mockPromptAsync = jest.fn();
jest.mock("expo-auth-session", () => ({
  useAuthRequest: () => [mockRequest, null, mockPromptAsync],
}));

const mockCompleteAuthSession = jest.fn(() => ({ type: "failed", message: "Not a popup" }));
jest.mock("expo-web-browser", () => ({
  maybeCompleteAuthSession: () => mockCompleteAuthSession(),
}));

const mockDb = {
  connect: jest.fn(async () => {}),
  disconnect: jest.fn(async () => {}),
  disconnectAndClear: jest.fn(async () => {}),
  // The upload queue (ps_crud) is empty.
  getOptional: jest.fn(async () => ({ n: 0 })),
};

// The root banners count the sync problems.
let mockProblemCount = 0;
jest.mock("@powersync/react", () => ({
  ...jest.requireActual("@powersync/react"),
  useQuery: () => ({ data: [{ n: mockProblemCount }], isLoading: false }),
  // The fake database never syncs, so the recurring generator does not run.
  useStatus: () => ({ hasSynced: false }),
}));

jest.mock("../../src/data/db", () => ({ createDatabase: async () => mockDb }));

jest.mock("expo-font", () => ({ useFonts: () => [true, null] }));

// The web callback reads the pending silent login from sessionStorage.
const pendingLogins = new Map<string, string>();
Object.defineProperty(globalThis, "sessionStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => pendingLogins.get(key) ?? null,
    setItem: (key: string, value: string) => pendingLogins.set(key, value),
    removeItem: (key: string) => pendingLogins.delete(key),
  },
});

const tokens: TokenResponse = {
  access_token: "access-1",
  expires_in: 600,
  user_id: "user-1",
  refresh_token: "refresh-1",
};

function LogoutPage() {
  const { logout } = useSessionActions();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Log out" onPress={() => void logout().catch(() => {})}>
      <Text>Log out</Text>
    </Pressable>
  );
}

function renderApp(initialUrl: string) {
  return renderRouter(
    {
      _layout: RootLayout,
      index: Index,
      "(auth)/login": Login,
      "auth/callback": AuthCallback,
      "(main)/_layout": () => <Slot />,
      "(main)/spending": () => <Text>Spending page</Text>,
      "sync-problems": () => <Text>Sync problems page</Text>,
      settings: LogoutPage,
    },
    { initialUrl },
  );
}

beforeEach(() => {
  mockProblemCount = 0;
  jest.clearAllMocks();
  pendingLogins.clear();
  mockAuth.status = "signedOut";
  mockAuth.userId = null;
});

describe("login", () => {
  it("shows one Log in button, which opens the auth page with a normal browser session", async () => {
    mockPromptAsync.mockResolvedValue({ type: "cancel" });
    await renderApp("/login");

    await fireEvent.press(await screen.findByRole("button", { name: "Log in" }));

    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(mockPromptAsync).toHaveBeenCalledWith({ preferEphemeralSession: false });
  });

  it("exchanges the code with the code verifier of the request, then signs in", async () => {
    mockPromptAsync.mockResolvedValue({ type: "success", params: { code: "code-1", state: "state-1" } });
    mockClient.exchangeCode.mockResolvedValue({ ok: true, value: tokens });
    await renderApp("/login");

    await fireEvent.press(await screen.findByRole("button", { name: "Log in" }));

    await waitFor(() => expect(mockAuth.signIn).toHaveBeenCalledWith(tokens));
    expect(mockClient.exchangeCode).toHaveBeenCalledWith("code-1", "verifier-1");
  });

  it("shows no error and stays when the user cancels", async () => {
    mockPromptAsync.mockResolvedValue({ type: "cancel" });
    const router = await renderApp("/login");

    await fireEvent.press(await screen.findByRole("button", { name: "Log in" }));
    await act(async () => {});

    expect(mockClient.exchangeCode).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(router.getPathname()).toBe("/login");
    expect(screen.getByRole("button", { name: "Log in" })).toBeEnabled();
  });

  it("shows the connection error when the exchange fails with network", async () => {
    mockPromptAsync.mockResolvedValue({ type: "success", params: { code: "code-1" } });
    mockClient.exchangeCode.mockResolvedValue({ ok: false, error: "network" });
    await renderApp("/login");

    await fireEvent.press(await screen.findByRole("button", { name: "Log in" }));

    expect(await screen.findByText("No connection. Try again.")).toBeOnTheScreen();
    expect(mockAuth.signIn).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Log in" })).toBeEnabled();
  });

  it("shows an error and enables Log in again when the sign-in fails", async () => {
    mockPromptAsync.mockResolvedValue({ type: "success", params: { code: "code-1" } });
    mockClient.exchangeCode.mockResolvedValue({ ok: true, value: tokens });
    mockAuth.signIn.mockRejectedValueOnce(new Error("storage failed"));
    await renderApp("/login");

    await fireEvent.press(await screen.findByRole("button", { name: "Log in" }));

    expect(await screen.findByText("Could not finish the login. Try again.")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Log in" })).toBeEnabled();
  });
});

describe("web callback", () => {
  it("exchanges the code of a silent login and goes to /, which opens the app", async () => {
    pendingLogins.set("auth_pending_login", JSON.stringify({ state: "state-1", codeVerifier: "verifier-2" }));
    mockAuth.status = "reauthRequired";
    mockAuth.userId = "user-1";
    mockClient.exchangeCode.mockResolvedValue({ ok: true, value: tokens });
    const router = await renderApp("/auth/callback?code=code-2&state=state-1");

    expect(await screen.findByText("Spending page")).toBeOnTheScreen();
    expect(router.getPathname()).toBe("/spending");
    expect(mockClient.exchangeCode).toHaveBeenCalledWith("code-2", "verifier-2");
    expect(mockAuth.signIn).toHaveBeenCalledWith(tokens);
    expect(pendingLogins.size).toBe(0);
  });

  it("goes back to the saved path and search after the exchange, and clears it", async () => {
    pendingLogins.set("auth_pending_login", JSON.stringify({ state: "state-1", codeVerifier: "verifier-2" }));
    pendingLogins.set("mt.returnTo", "/sync-problems?from=reload");
    mockAuth.status = "reauthRequired";
    mockAuth.userId = "user-1";
    mockClient.exchangeCode.mockResolvedValue({ ok: true, value: tokens });
    const router = await renderApp("/auth/callback?code=code-2&state=state-1");

    expect(await screen.findByText("Sync problems page")).toBeOnTheScreen();
    expect(router.getPathname()).toBe("/sync-problems");
    expect(router.getSearchParams()).toEqual({ from: "reload" });
    expect(pendingLogins.size).toBe(0);
  });

  it.each(["//evil.example/x", "https://evil.example/x", "/login", "/auth/callback?code=1"])(
    "goes to / when the saved path is %s",
    async (saved) => {
      pendingLogins.set("auth_pending_login", JSON.stringify({ state: "state-1", codeVerifier: "verifier-2" }));
      pendingLogins.set("mt.returnTo", saved);
      mockAuth.status = "reauthRequired";
      mockAuth.userId = "user-1";
      mockClient.exchangeCode.mockResolvedValue({ ok: true, value: tokens });
      const router = await renderApp("/auth/callback?code=code-2&state=state-1");

      expect(await screen.findByText("Spending page")).toBeOnTheScreen();
      expect(router.getPathname()).toBe("/spending");
      expect(pendingLogins.size).toBe(0);
    },
  );

  it("goes to /login without an exchange when the state does not match", async () => {
    pendingLogins.set("auth_pending_login", JSON.stringify({ state: "state-1", codeVerifier: "verifier-2" }));
    const router = await renderApp("/auth/callback?code=code-2&state=other");

    await waitFor(() => expect(router.getPathname()).toBe("/login"));
    expect(mockClient.exchangeCode).not.toHaveBeenCalled();
    expect(mockAuth.signIn).not.toHaveBeenCalled();
  });

  it("goes to /login on login_required, and a known user gets the Log in again screen", async () => {
    pendingLogins.set("auth_pending_login", JSON.stringify({ state: "state-1", codeVerifier: "verifier-2" }));
    // AuthProvider is in reauthRequired on the callback route when a last user is known.
    mockAuth.status = "reauthRequired";
    mockAuth.userId = "user-1";
    const router = await renderApp("/auth/callback?error=login_required&state=state-1");

    // The login route is only for signedOut, so the app opens with the Log in again modal.
    expect(await screen.findByText("Spending page")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Log in again" })).toBeOnTheScreen();
    expect(router.getPathname()).toBe("/spending");
    expect(mockClient.exchangeCode).not.toHaveBeenCalled();
    expect(pendingLogins.size).toBe(0);
  });

  it("goes to /login on login_required when no user is known", async () => {
    const router = await renderApp("/auth/callback?error=login_required");

    await waitFor(() => expect(router.getPathname()).toBe("/login"));
    expect(screen.getByRole("button", { name: "Log in" })).toBeOnTheScreen();
  });

  it("does nothing in the login popup, which the opener completes", async () => {
    mockCompleteAuthSession.mockReturnValueOnce({ type: "success", message: "" });
    const router = await renderApp("/auth/callback?code=code-3&state=state-3");
    await act(async () => {});

    expect(mockClient.exchangeCode).not.toHaveBeenCalled();
    expect(router.getPathname()).toBe("/auth/callback");
  });
});

describe("root gate", () => {
  it("sends signedOut users to login", async () => {
    const router = await renderApp("/spending");

    expect(await screen.findByRole("button", { name: "Log in" })).toBeOnTheScreen();
    expect(router.getPathname()).toBe("/login");
    expect(screen.queryByText("Spending page")).toBeNull();
  });

  it("shows the login as a modal over the app in reauthRequired", async () => {
    mockAuth.status = "reauthRequired";
    mockAuth.userId = "user-1";
    const router = await renderApp("/spending");

    expect(await screen.findByText("Spending page")).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: "Log in again" })).toBeOnTheScreen();
    expect(router.getPathname()).toBe("/spending");
  });

  it("logs in again from the modal with the same flow", async () => {
    mockAuth.status = "reauthRequired";
    mockAuth.userId = "user-1";
    mockPromptAsync.mockResolvedValue({ type: "success", params: { code: "code-1" } });
    mockClient.exchangeCode.mockResolvedValue({ ok: true, value: tokens });
    await renderApp("/spending");

    await fireEvent.press(await screen.findByRole("button", { name: "Log in again" }));

    await waitFor(() => expect(mockAuth.signIn).toHaveBeenCalledWith(tokens));
    expect(mockPromptAsync).toHaveBeenCalledWith({ preferEphemeralSession: false });
    expect(mockClient.exchangeCode).toHaveBeenCalledWith("code-1", "verifier-1");
  });

  it("connects the database when signed in", async () => {
    mockAuth.status = "signedIn";
    mockAuth.userId = "user-1";
    await renderApp("/spending");

    expect(await screen.findByText("Spending page")).toBeOnTheScreen();
    await act(async () => {});
    expect(mockDb.connect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Log in again" })).toBeNull();
    expect(screen.queryByText("Needs attention")).toBeNull();
  });

  it("shows the Log in again banner, which opens the login again after a close", async () => {
    mockAuth.status = "reauthRequired";
    mockAuth.userId = "user-1";
    await renderApp("/spending");

    expect(await screen.findByText("Your session has ended. Your changes stay on this device until you log in.")).toBeOnTheScreen();
    // The swipe down of the page sheet calls onRequestClose of the modal.
    let modal = screen.getByRole("button", { name: "Log in again" }).parent;
    while (modal && !modal.props.onRequestClose) modal = modal.parent;
    await act(async () => modal?.props.onRequestClose());
    expect(screen.queryByRole("button", { name: "Log in again" })).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Log in" }));
    expect(screen.getByRole("button", { name: "Log in again" })).toBeOnTheScreen();
  });

  it("shows the Needs attention banner, which opens the sync problems", async () => {
    mockAuth.status = "signedIn";
    mockAuth.userId = "user-1";
    mockProblemCount = 2;
    const router = await renderApp("/spending");

    expect(await screen.findByText("Needs attention")).toBeOnTheScreen();
    expect(screen.getByText("The server did not accept 2 changes.")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Review" }));

    expect(await screen.findByText("Sync problems page")).toBeOnTheScreen();
    expect(router.getPathname()).toBe("/sync-problems");
  });

  it("connects the database again when the server does not end the session at logout", async () => {
    mockAuth.status = "signedIn";
    mockAuth.userId = "user-1";
    mockAuth.signOut.mockRejectedValueOnce(new Error("logout failed: network"));
    await renderApp("/settings");
    await act(async () => {});
    expect(mockDb.connect).toHaveBeenCalledTimes(1);

    await fireEvent.press(await screen.findByRole("button", { name: "Log out" }));
    await act(async () => {});

    // The local data was cleared before the API call. The user is still signed in, so sync downloads it again.
    expect(mockDb.disconnectAndClear).toHaveBeenCalledTimes(1);
    expect(mockDb.connect).toHaveBeenCalledTimes(2);
  });
});
