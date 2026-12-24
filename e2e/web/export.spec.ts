import { readFile } from "node:fs/promises";

import { addTransaction, expect, goToPage, logIn, newUser, test, waitForSynced } from "./fixtures.ts";

test("export the current month as a file", async ({ page }) => {
  const user = await newUser({ currency: "EUR" });
  await logIn(page, user);
  await waitForSynced(page);
  await addTransaction(page, { type: "income", amount: "100", name: "Pay day", category: "Salary", account: "Wallet" });
  await addTransaction(page, { type: "expense", amount: "12.50", name: "Groceries run", category: "Groceries", account: "Wallet" });

  await goToPage(page, "transactions");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("menuitem").first().click();
  const download = await downloading;

  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  expect(download.suggestedFilename()).toBe(`money-tracker-${month}.json`);
  const data = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(data).toMatchObject({
    version: 1,
    month,
    currency: "EUR",
    income: [{ name: "Pay day", amount: "100.00" }],
    expenses: [{ name: "Groceries", amount: "12.50" }],
  });
  expect(data.accounts).toContainEqual({ name: "Wallet", balance: "87.50" });
});
