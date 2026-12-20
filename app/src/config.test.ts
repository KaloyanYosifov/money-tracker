jest.mock("react-native", () => ({ Platform: { OS: "web" } }));

describe("getPowerSyncUrl on the web", () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.resetModules();
    fetchMock.mockReset();
    global.fetch = fetchMock;
    delete process.env.EXPO_PUBLIC_POWERSYNC_URL;
    delete process.env.EXPO_PUBLIC_AUTH_ISSUER;
    // The test window has no location, so API_URL needs a value.
    process.env.EXPO_PUBLIC_API_URL = "http://api.test";
  });

  function load() {
    return jest.requireActual<typeof import("./config")>("./config");
  }

  it("reads the URL from /config.json one time", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ powersyncUrl: "https://sync.example" }) });
    const { getPowerSyncUrl } = load();
    await expect(getPowerSyncUrl()).resolves.toBe("https://sync.example");
    await expect(getPowerSyncUrl()).resolves.toBe("https://sync.example");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/config.json");
  });

  it("uses the build-time URL without a request", async () => {
    process.env.EXPO_PUBLIC_POWERSYNC_URL = "https://build.example";
    const { getPowerSyncUrl } = load();
    await expect(getPowerSyncUrl()).resolves.toBe("https://build.example");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an empty URL after a failed request and tries again on the next call", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ powersyncUrl: "https://sync.example" }) });
    const { getPowerSyncUrl } = load();
    await expect(getPowerSyncUrl()).resolves.toBe("");
    await expect(getPowerSyncUrl()).resolves.toBe("https://sync.example");
  });

  it("tries again on the next call after an HTTP error", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ authIssuer: "https://auth.example" }) });
    const { getAuthIssuer } = load();
    await expect(getAuthIssuer()).resolves.toBe("");
    await expect(getAuthIssuer()).resolves.toBe("https://auth.example");
  });

  it("reads the auth issuer from the same /config.json request", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ powersyncUrl: "https://sync.example", authIssuer: "https://auth.example" }),
    });
    const { getAuthIssuer, getPowerSyncUrl } = load();
    await expect(getAuthIssuer()).resolves.toBe("https://auth.example");
    await expect(getPowerSyncUrl()).resolves.toBe("https://sync.example");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the build-time auth issuer without a request", async () => {
    process.env.EXPO_PUBLIC_AUTH_ISSUER = "https://auth.build.example";
    const { getAuthIssuer } = load();
    await expect(getAuthIssuer()).resolves.toBe("https://auth.build.example");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
