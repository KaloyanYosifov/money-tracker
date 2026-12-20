import { API_URL } from "../config";

export type SetupError = "invalid_currency" | "unauthorized" | "network" | "server";

export type SetupResult = { ok: true } | { ok: false; error: SetupError };

export interface SetupApi {
  /** True when the user has no default data yet. Rejects when the API cannot answer. */
  needsSetup(): Promise<boolean>;
  /** Creates the default data with the currency. A second call keeps the first currency. */
  setCurrency(currency: string): Promise<SetupResult>;
}

export const CURRENCY_CODE = /^[A-Z]{3}$/;

export function createSetupApi(options: {
  apiUrl?: string;
  getAccessToken: () => Promise<string | null>;
  fetch?: typeof fetch;
}): SetupApi {
  const apiUrl = options.apiUrl ?? API_URL;
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));

  return {
    async needsSetup() {
      const token = await options.getAccessToken();
      if (!token) throw new Error("no access token");
      const res = await doFetch(`${apiUrl}/api/setup`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`setup check failed with status ${res.status}`);
      const body = (await res.json()) as { needs_setup?: unknown };
      return body.needs_setup === true;
    },

    async setCurrency(currency) {
      const token = await options.getAccessToken();
      if (!token) return { ok: false, error: "unauthorized" };
      let res: Response;
      try {
        res = await doFetch(`${apiUrl}/api/setup`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ currency }),
        });
      } catch {
        return { ok: false, error: "network" };
      }
      if (res.ok) return { ok: true };
      if (res.status === 400) return { ok: false, error: "invalid_currency" };
      if (res.status === 401) return { ok: false, error: "unauthorized" };
      return { ok: false, error: "server" };
    },
  };
}
