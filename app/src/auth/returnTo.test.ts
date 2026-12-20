import { RETURN_TO_KEY, safeReturnTo, saveReturnTo, takeReturnTo } from "./returnTo";

const store = new Map<string, string>();

beforeAll(() => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
});

afterAll(() => {
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

beforeEach(() => store.clear());

describe("safeReturnTo", () => {
  it.each(["/", "/spending", "/settings?tab=data", "/plan/rules?id=1#x"])("keeps the relative path %s", (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });

  it.each([
    null,
    "",
    "spending",
    "https://evil.example/x",
    "//evil.example/x",
    "/\\evil.example/x",
    "/auth/callback",
    "/auth/callback?code=1&state=2",
    "/login",
    "/login?x=1",
  ])("is / for %p", (value) => {
    expect(safeReturnTo(value)).toBe("/");
  });
});

describe("saveReturnTo and takeReturnTo", () => {
  it("saves the path and the search, and takes them once", () => {
    saveReturnTo({ pathname: "/settings", search: "?tab=data" });
    expect(store.get(RETURN_TO_KEY)).toBe("/settings?tab=data");

    expect(takeReturnTo()).toBe("/settings?tab=data");
    expect(store.has(RETURN_TO_KEY)).toBe(false);
    expect(takeReturnTo()).toBe("/");
  });

  it("clears an unsafe value and returns /", () => {
    store.set(RETURN_TO_KEY, "//evil.example");
    expect(takeReturnTo()).toBe("/");
    expect(store.has(RETURN_TO_KEY)).toBe(false);
  });

  it("uses RETURN_TO_KEY mt.returnTo", () => {
    expect(RETURN_TO_KEY).toBe("mt.returnTo");
  });
});
