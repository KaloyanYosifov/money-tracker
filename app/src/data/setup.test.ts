import { createSetupApi } from "./setup";

function jsonResponse(status: number, body?: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn();
});

function api(token: string | null = "tok") {
  return createSetupApi({ apiUrl: "https://money.test", getAccessToken: async () => token, fetch: fetchMock });
}

describe("needsSetup", () => {
  it.each([true, false])("sends a GET with the bearer token and returns needs_setup %s", async (value) => {
    fetchMock.mockResolvedValue(jsonResponse(200, { needs_setup: value }));

    expect(await api().needsSetup()).toBe(value);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://money.test/api/setup");
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe("Bearer tok");
  });

  it("rejects on a server error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "server" }));

    await expect(api().needsSetup()).rejects.toThrow();
  });

  it("rejects without a token and sends no request", async () => {
    await expect(api(null).needsSetup()).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("setCurrency", () => {
  it("posts the currency and returns ok on 204", async () => {
    fetchMock.mockResolvedValue(jsonResponse(204));

    expect(await api().setCurrency("EUR")).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://money.test/api/setup");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({ currency: "EUR" });
  });

  it("returns invalid_currency on 400", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "invalid_currency" }));

    expect(await api().setCurrency("EUR")).toEqual({ ok: false, error: "invalid_currency" });
  });

  it("returns server on 500", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "server" }));

    expect(await api().setCurrency("EUR")).toEqual({ ok: false, error: "server" });
  });

  it("returns network when fetch throws", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));

    expect(await api().setCurrency("EUR")).toEqual({ ok: false, error: "network" });
  });

  it("returns unauthorized without a token", async () => {
    expect(await api(null).setCurrency("EUR")).toEqual({ ok: false, error: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
