import { Platform } from "react-native";

// Expo inlines EXPO_PUBLIC_* values at build time. Read them with the full
// process.env.NAME expression, or the bundler does not replace them.
const apiUrlFromEnv = process.env.EXPO_PUBLIC_API_URL;

export const API_URL: string =
  apiUrlFromEnv || (Platform.OS === "web" && typeof window !== "undefined" ? window.location.origin : "");

export const POWERSYNC_URL: string = process.env.EXPO_PUBLIC_POWERSYNC_URL ?? "";

export const AUTH_ISSUER: string = process.env.EXPO_PUBLIC_AUTH_ISSUER ?? "";

interface RuntimeConfig {
  powersyncUrl?: string;
  authIssuer?: string;
}

let runtimeConfig: Promise<RuntimeConfig> | null = null;

/** The web image serves /config.json from its environment, so one image works in each environment. */
function getRuntimeConfig(): Promise<RuntimeConfig> {
  runtimeConfig ??= fetch("/config.json")
    .then((res) => {
      if (!res.ok) throw new Error(`config.json: HTTP ${res.status}`);
      return res.json();
    })
    .catch(() => {
      // Try again on the next call, for example after the network comes back.
      runtimeConfig = null;
      return {};
    });
  return runtimeConfig;
}

/**
 * The PowerSync URL. A build-time EXPO_PUBLIC_POWERSYNC_URL wins. Without it, the
 * web app reads powersyncUrl from /config.json.
 */
export function getPowerSyncUrl(): Promise<string> {
  if (POWERSYNC_URL || Platform.OS !== "web") {
    return Promise.resolve(POWERSYNC_URL);
  }
  return getRuntimeConfig().then((config) => config.powersyncUrl ?? "");
}

/**
 * The OIDC issuer. A build-time EXPO_PUBLIC_AUTH_ISSUER wins. Without it, the
 * web app reads authIssuer from /config.json.
 */
export function getAuthIssuer(): Promise<string> {
  if (AUTH_ISSUER || Platform.OS !== "web") {
    return Promise.resolve(AUTH_ISSUER);
  }
  return getRuntimeConfig().then((config) => config.authIssuer ?? "");
}
