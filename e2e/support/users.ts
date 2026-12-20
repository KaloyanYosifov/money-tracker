import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";

import { chromium, type Page } from "@playwright/test";

import { userIdByEmail } from "./db.ts";
import { fetchWithRetry } from "./http.ts";
import { API_URL, AUTH_URL, compose, WEB_URL } from "./stack.ts";
import { codeAt, markStepUsed, msLeftInStep, nextCode } from "./totp.ts";

const CLIENT_ID = "money-tracker";
const REDIRECT_URI = `${WEB_URL}/auth/callback`;
const STEP_MS = 30_000;
// The invite confirm types the code of the step before the current one. That code is valid only
// until the current step ends, so the confirm waits for a step with this much time left.
const CONFIRM_MIN_LEFT_MS = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface TestUser {
  userId: string;
  email: string;
  password: string;
  totpSecret: string;
  recoveryCodes: string[];
}

export interface CreateUserOptions {
  email?: string;
  password?: string;
  currency?: string;
}

/** Makes an invite with `auth-server admin invite` in the auth container and returns its URL. */
export function createInvite(email: string): string {
  const out = compose(["exec", "-T", "auth", "/auth-server", "admin", "invite", "--email", email]);
  const url = out
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith(`${AUTH_URL}/invite?token=`));
  if (!url) throw new Error(`no invite URL in: ${out}`);
  return url;
}

/**
 * Runs fn with a page of a new headless Chromium. The login rate limit of the auth service is
 * per IP, so each page sends its own X-Real-IP, as the browser contexts do in fixtures.ts.
 */
async function withAuthPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      extraHTTPHeaders: { "X-Real-IP": `10.198.${randomInt(256)}.${randomInt(1, 255)}` },
    });
    return await fn(await context.newPage());
  } finally {
    await browser.close();
  }
}

/** Fills the login form of the auth service and the TOTP code of a step that it did not see yet. */
export async function fillAuthLogin(page: Page, user: TestUser): Promise<void> {
  await page.getByLabel("Email", { exact: true }).fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await page.getByLabel("Code", { exact: true }).fill(await nextCode(user.totpSecret));
  await page.getByRole("button", { name: "Continue" }).click();
}

/**
 * Creates a user with TOTP set up through the invite pages of the auth service.
 * The user has no data in money-tracker yet, so the first login shows the currency setup.
 */
export async function registerUser(options: CreateUserOptions = {}): Promise<TestUser> {
  const email = options.email ?? `e2e-${randomUUID()}@example.test`;
  const password = options.password ?? `pw-${randomUUID()}`;
  const inviteUrl = createInvite(email);

  const { totpSecret, recoveryCodes } = await withAuthPage(async (page) => {
    await page.goto(inviteUrl);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Continue" }).click();
    const secret = (await page.locator("#secret").textContent())?.trim();
    if (!secret) throw new Error("no TOTP secret on the invite page");

    // The step before the current one, so that the next login can use the current step.
    if (msLeftInStep() < CONFIRM_MIN_LEFT_MS) await sleep(msLeftInStep() + 50);
    const at = Date.now() - STEP_MS;
    await page.getByLabel("Code", { exact: true }).fill(codeAt(secret, at));
    await page.getByRole("button", { name: "Confirm" }).click();
    await page.getByRole("heading", { name: "Recovery codes" }).waitFor();
    markStepUsed(secret, at);
    const codes = (await page.locator("li code").allTextContents()).map((code) => code.trim());
    return { totpSecret: secret, recoveryCodes: codes };
  });

  const userId = userIdByEmail(email);
  if (!userId) throw new Error(`no user for ${email} in the auth database`);
  return { userId, email, password, totpSecret, recoveryCodes };
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string
}

async function discovery(): Promise<Discovery> {
  const res = await fetchWithRetry(`${AUTH_URL}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`discovery: ${res.status} ${await res.text()}`);
  return (await res.json()) as Discovery;
}

/**
 * Logs the user in with the code flow and PKCE in a headless page, stops at the redirect to
 * the web callback, and exchanges the code. Returns the access token.
 */
export async function tokenFor(user: TestUser): Promise<string> {
  const endpoints = await discovery();
  const verifier = randomBytes(32).toString("base64url");
  const state = randomUUID();
  const authorize = new URL(endpoints.authorization_endpoint);
  authorize.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid email",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
  }).toString();

  // A route cannot stop the redirect to the callback, so this reads the URL of its request.
  // The browser closes before the web app could use the code.
  const callback = await withAuthPage(async (page) => {
    const [request] = await Promise.all([
      page.waitForRequest((req) => req.url().startsWith(REDIRECT_URI)),
      (async () => {
        await page.goto(authorize.href);
        await fillAuthLogin(page, user);
      })(),
    ]);
    return new URL(request.url());
  });
  const code = callback.searchParams.get("code");
  if (!code || callback.searchParams.get("state") !== state) {
    throw new Error(`login of ${user.email} failed: ${callback.href}`);
  }

  const res = await fetchWithRetry(endpoints.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error(`token exchange: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

/**
 * Creates a user with TOTP set up, through the auth service and the real API.
 * The user has the default categories, accounts and settings.
 */
export async function createUser(options: CreateUserOptions = {}): Promise<TestUser> {
  const user = await registerUser(options);
  const token = await tokenFor(user);
  const res = await fetchWithRetry(`${API_URL}/api/setup`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ currency: options.currency ?? "EUR" }),
  });
  if (!res.ok) throw new Error(`POST /api/setup: ${res.status} ${await res.text()}`);
  return user;
}
