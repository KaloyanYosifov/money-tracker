import type { Page } from "@playwright/test";

import { query } from "../support/db.ts";
import { psql } from "../support/stack.ts";
import { expect, logIn, newUser, test, waitForSynced } from "./fixtures.ts";

const FAKE_ANSWER = "This answer comes from the fake AI gateway.";

// The e2e stack runs the AI gateway with AI_FAKE=1. The fake daily run writes only a tip card,
// so the budget card is inserted on the server and syncs down like a card of the daily run.
test("turn on AI Insights, ask about a category and accept a budget card", async ({ page }) => {
  const user = await newUser();
  await logIn(page, user);
  await waitForSynced(page);

  // The tab shows only while the switch is on.
  await expect(page.getByRole("tab", { name: "AI Insights" })).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // react-native-web renders two switch roles (the wrapper and the input), so find it by test ID.
  await page.getByTestId("insights-switch").click();
  await expect
    .poll(() => query("SELECT insights_enabled FROM user_settings WHERE user_id = :'user_id';", { user_id: user.userId }))
    .toEqual([["t"]]);
  await page.getByRole("button", { name: "Back" }).click();

  await page.getByRole("tab", { name: "AI Insights" }).click();
  await expect(page).toHaveURL(/\/insights$/);
  await expect(page.getByText("No suggestions yet.")).toBeVisible();

  // The on-demand path: the API worker sends the question to the fake gateway, and the answer syncs down.
  await page.getByTestId("ask-category").click();
  const categorySheet = page.getByRole("radiogroup", { name: "Category" });
  await categorySheet.getByRole("radio", { name: "Groceries", exact: true }).click();
  // WebKit can lose text that is typed while the sheet still closes.
  await expect(categorySheet).toBeHidden();
  const question = page.getByLabel("Question", { exact: true });
  await question.fill("How much do I spend on groceries?");
  await expect(question).toHaveValue("How much do I spend on groceries?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(question).toHaveValue("");
  await expect(page.getByText("How much do I spend on groceries?")).toBeVisible();
  await expect(page.getByText(FAKE_ANSWER)).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(() => query("SELECT status FROM insight_questions WHERE user_id = :'user_id';", { user_id: user.userId }))
    .toEqual([["answered"]]);

  // A budget card for Groceries.
  const groceries = query("SELECT id FROM categories WHERE user_id = :'user_id' AND name = 'Groceries';", {
    user_id: user.userId,
  })[0][0];
  const cardId = crypto.randomUUID();
  psql(
    `INSERT INTO insights (id, user_id, kind, title, body, fingerprint, status, action)
     VALUES (:'id', :'user_id', 'budget', 'Set a groceries budget', 'You spend about the same each month.',
             'e2e:budget', 'open', json_build_object('category_id', :'category_id', 'amount_minor', 20000));`,
    { vars: { id: cardId, user_id: user.userId, category_id: groceries } },
  );

  const card = page.getByTestId(`insight-card-${cardId}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole("button", { name: "Set budget" }).click();
  await expect(page.getByRole("heading", { name: "Budget for Groceries" })).toBeVisible();
  await page.getByLabel("Amount", { exact: true }).fill("150");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card).toBeHidden();

  await waitForSynced(page);
  await expect
    .poll(() =>
      query("SELECT amount_minor FROM budgets WHERE user_id = :'user_id' AND category_id = :'category_id';", {
        user_id: user.userId,
        category_id: groceries,
      }),
    )
    .toEqual([["15000"]]);
  await expect
    .poll(() => query("SELECT status FROM insights WHERE id = :'id';", { id: cardId }))
    .toEqual([["accepted"]]);
});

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

// The fake gateway answers portfolio_news with no items and portfolio_advice with one tip card.
test("run the advisor now and see its card", async ({ page }) => {
  const user = await newUser({ currency: "USD" });
  await logIn(page, user);
  await waitForSynced(page);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByTestId("insights-switch").click();
  await expect
    .poll(() => query("SELECT insights_enabled FROM user_settings WHERE user_id = :'user_id';", { user_id: user.userId }))
    .toEqual([["t"]]);
  await page.getByRole("button", { name: "Back" }).click();

  await page.getByRole("tab", { name: "Portfolio", exact: true }).filter({ visible: true }).click();
  await addAssetWithBuy(page, "zzadv", "2", 10);
  await expect(page.getByRole("button", { name: /^ZZADV Test Corp, .*200\.00$/ })).toBeVisible({ timeout: 60_000 });

  await page.getByRole("tab", { name: "AI Insights" }).click();
  await expect(page).toHaveURL(/\/insights$/);
  await expect(page.getByRole("heading", { name: "Advisor" })).toBeVisible();
  await page.getByRole("button", { name: "Run now", exact: true }).click();

  const advisor = page.getByTestId("insights-advisor");
  await expect(advisor.getByText("Fake advisor tip", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Run now", exact: true })).toBeDisabled();
  await expect(page.getByTestId("advisor-next")).toHaveText(/^Next run possible at /);
  await expect
    .poll(() => query("SELECT status, cards_written FROM advisor_runs WHERE user_id = :'user_id';", { user_id: user.userId }))
    .toEqual([["done", "1"]]);
});
