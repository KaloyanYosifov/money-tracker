import { countRows, userIdByEmail } from "../support/db.ts";
import { codeAt } from "../support/totp.ts";
import { registerUser } from "../support/users.ts";
import {
  addTransaction,
  blockUploads,
  expect,
  expectSignedIn,
  goToPage,
  logIn,
  logInThroughAuthPage,
  newUser,
  nextCode,
  openAuthPage,
  serverTransactions,
  test,
  transactionRow,
  unblockUploads,
  waitForSynced,
} from "./fixtures.ts";

test("a new user picks the currency on the first login", async ({ page }) => {
  const user = await registerUser();
  expect(userIdByEmail(user.email)).toBe(user.userId);

  await logInThroughAuthPage(page, user);
  await expect(page.getByRole("heading", { name: "Pick your currency" })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Currency (ISO code, for example EUR)").fill("EUR");
  await page.getByRole("button", { name: "Continue" }).click();

  await expectSignedIn(page);
  await expect(page).toHaveURL(/\/spending/);
  expect(countRows("accounts", user.userId)).toBeGreaterThan(0);
});

test("login needs the password and a TOTP code, and a wrong code shows the error", async ({ page }) => {
  const user = await newUser();
  await page.goto("/login");
  const authPage = await openAuthPage(page);
  await authPage.getByLabel("Email", { exact: true }).fill(user.email);
  await authPage.getByLabel("Password", { exact: true }).fill(`${user.password}-wrong`);
  await authPage.getByRole("button", { name: "Log in" }).click();
  await expect(authPage.getByRole("alert")).toHaveText("The email or password is not correct.");

  await authPage.getByLabel("Password", { exact: true }).fill(user.password);
  await authPage.getByRole("button", { name: "Log in" }).click();
  await expect(authPage.getByRole("heading", { name: "Authenticator code" })).toBeVisible();

  // A code from 10 minutes ago is outside the accepted window.
  const wrong = codeAt(user.totpSecret, Date.now() - 10 * 60_000);
  await authPage.getByLabel("Code", { exact: true }).fill(wrong);
  await authPage.getByRole("button", { name: "Continue" }).click();
  await expect(authPage.getByRole("alert")).toHaveText("The code is not correct.");

  await authPage.getByLabel("Code", { exact: true }).fill(await nextCode(user.totpSecret));
  await authPage.getByRole("button", { name: "Continue" }).click();
  await expectSignedIn(page);
});

test("a recovery code works once", async ({ page }) => {
  const user = await newUser();
  const [recoveryCode] = user.recoveryCodes;

  async function loginWithRecoveryCode() {
    await page.goto("/login");
    const authPage = await openAuthPage(page);
    await authPage.getByLabel("Email", { exact: true }).fill(user.email);
    await authPage.getByLabel("Password", { exact: true }).fill(user.password);
    await authPage.getByRole("button", { name: "Log in" }).click();
    await authPage.getByRole("link", { name: "Use a recovery code" }).click();
    await authPage.getByLabel("Recovery code", { exact: true }).fill(recoveryCode);
    await authPage.getByRole("button", { name: "Continue" }).click();
    return authPage;
  }

  await loginWithRecoveryCode();
  await expectSignedIn(page);

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("heading", { name: "Log in", exact: true })).toBeVisible();

  const authPage = await loginWithRecoveryCode();
  await expect(authPage.getByRole("alert")).toHaveText("The code is not correct.");
});

test("a reload keeps the session through the auth service", async ({ page }) => {
  const user = await newUser();
  await logIn(page, user);

  await page.reload();
  await expectSignedIn(page);
  await expect(page.getByRole("heading", { name: "Log in", exact: true })).toHaveCount(0);
});

test("logout deletes the local data", async ({ page, context }) => {
  const user = await newUser();
  await logIn(page, user);
  await waitForSynced(page);

  // A change that never reaches the server exists only in the local database.
  await blockUploads(context);
  await addTransaction(page, { type: "expense", amount: "4.20", name: "Local only", category: "Eating Out" });
  await goToPage(page, "transactions");
  await expect(transactionRow(page, "Local only")).toBeVisible();

  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("heading", { name: "Log in", exact: true })).toBeVisible();
  expect(dialogs).toEqual(["1 change is not synced yet and will be lost. Log out?"]);
  await unblockUploads(context);

  await logIn(page, user);
  await waitForSynced(page);
  await goToPage(page, "transactions");
  await expect(transactionRow(page, "Local only")).toHaveCount(0);
  expect(serverTransactions(user.userId, "Local only")).toHaveLength(0);
});
