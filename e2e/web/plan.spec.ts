import type { Page } from "@playwright/test";

import { query } from "../support/db.ts";
import { expect, logIn, newUser, test, waitForSynced } from "./fixtures.ts";

function previousMonthDate(day: number) {
  const now = new Date();
  const month = new Date(now.getFullYear(), now.getMonth() - 1, day);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${month.getFullYear()}-${pad(month.getMonth() + 1)}-${pad(day)}`;
}

/** Adds an asset from the portfolio screen and enters one buy at 100 USD in the trade form that opens. */
async function addAssetWithBuy(page: Page, search: string, quantity: string, day: number): Promise<void> {
  await page.getByRole("button", { name: "Add asset" }).filter({ visible: true }).click();
  await page.getByLabel("Name or ticker", { exact: true }).fill(search);
  await page.getByRole("button", { name: new RegExp(`^${search.toUpperCase()} Test Corp, `) }).click();

  const title = page.getByRole("heading", { name: "New trade" });
  await expect(title).toBeVisible();
  // The form is ready when the new asset has synced to this device.
  const quantityField = page.getByLabel("Quantity", { exact: true });
  await expect(quantityField).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("trade-date").click();
  await page.getByRole("button", { name: "Previous month", exact: true }).click();
  await page.getByTestId(`day-${previousMonthDate(day)}`).click();
  // A browser can lose text that is typed while the date sheet still closes.
  await expect(page.getByRole("button", { name: "Previous month", exact: true })).toBeHidden();
  const price = page.getByLabel("Price per share (USD)", { exact: true });
  await quantityField.fill(quantity);
  await price.fill("100");
  await expect(quantityField).toHaveValue(quantity);
  await expect(price).toHaveValue("100");
  await page.getByTestId("trade-save").click();
  await expect(title).toBeHidden();
}

/** Fills the open group form and saves it. */
async function addGroup(page: Page, name: string, target: string, member: string): Promise<void> {
  await page.getByRole("button", { name: "Add group" }).filter({ visible: true }).click();
  const title = page.getByRole("heading", { name: "New group" });
  await expect(title).toBeVisible();
  const nameField = page.getByLabel("Name", { exact: true });
  const targetField = page.getByLabel("Target %", { exact: true });
  const bandField = page.getByLabel("Band %", { exact: true });
  await nameField.fill(name);
  await targetField.fill(target);
  await bandField.fill("5");
  await expect(nameField).toHaveValue(name);
  await expect(targetField).toHaveValue(target);
  await expect(bandField).toHaveValue("5");
  await page.getByRole("checkbox", { name: member, exact: true }).click();
  await page.getByTestId("group-save").click();
  await expect(title).toBeHidden();
}

test("set up a plan with groups and a rule, see the orders and check a trade", async ({ page }) => {
  const user = await newUser({ currency: "USD" });
  await logIn(page, user);
  await waitForSynced(page);

  await page.getByRole("tab", { name: "Portfolio", exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/portfolio$/);

  // The fake source gives a close of 100 USD, so ZZPLA is worth 700 and ZZPLB 300.
  await addAssetWithBuy(page, "zzpla", "7", 10);
  await addAssetWithBuy(page, "zzplb", "3", 11);
  await expect(page.getByRole("button", { name: /^ZZPLB Test Corp, .*300\.00$/ })).toBeVisible({ timeout: 60_000 });

  await page.getByRole("button", { name: "Plan", exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/plan$/);

  await addGroup(page, "Core", "60", "ZZPLA");
  await addGroup(page, "Growth", "40", "ZZPLB");

  // Core is 70% and Growth 30%, both outside their 5% bands, so 100 USD moves from ZZPLA to ZZPLB.
  await expect(page.getByText("Weight 70.00% · Target 60% · Drift +10.00%")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Weight 30.00% · Target 40% · Drift -10.00%")).toBeVisible();
  await expect(page.getByText("Sell ZZPLA", { exact: true })).toBeVisible();
  await expect(page.getByText("Buy ZZPLB", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Add rule" }).filter({ visible: true }).click();
  const ruleTitle = page.getByRole("heading", { name: "New rule" });
  await expect(ruleTitle).toBeVisible();
  const limit = page.getByLabel("Limit %", { exact: true });
  await limit.fill("10");
  await expect(limit).toHaveValue("10");
  await page.getByTestId("rule-save").click();
  await expect(ruleTitle).toBeHidden();

  await expect(page.getByText("Max 10% per position", { exact: true })).toBeVisible();
  await expect(page.getByText("Broken", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Check a trade" }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: "Check a trade" })).toBeVisible();
  await page.getByTestId("check-asset").click();
  await page.getByTestId("check-asset-option-ZZPLB").click();
  await expect(page.getByTestId("check-asset-option-ZZPLB")).toBeHidden();
  await page.getByRole("tab", { name: "Buy", exact: true }).filter({ visible: true }).click();
  const amount = page.getByLabel("Amount (USD)", { exact: true });
  await amount.fill("100");
  await expect(amount).toHaveValue("100");
  // ZZPLB becomes 400 of 1,100.
  await expect(page.getByText("Max 10% per position: ZZPLB becomes 36.36%", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: "Check a trade" })).toBeHidden();

  await waitForSynced(page);
  await expect
    .poll(() => query("SELECT count(*) FROM portfolio_groups WHERE user_id = :'user_id';", { user_id: user.userId })[0][0])
    .toBe("2");
  await expect
    .poll(() => query("SELECT count(*) FROM portfolio_rules WHERE user_id = :'user_id';", { user_id: user.userId })[0][0])
    .toBe("1");

  await page.reload();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByText("Core", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Growth", { exact: true })).toBeVisible();
  await expect(page.getByText("Max 10% per position", { exact: true })).toBeVisible();
});
