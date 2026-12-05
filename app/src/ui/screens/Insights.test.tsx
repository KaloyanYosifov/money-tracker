import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { createTestDatabase, loadFixture, type TestDatabase } from "../../../test/sqlite";
import * as advisorData from "../../data/advisor";
import * as insights from "../../data/insights";
import { amountInputText, formatAmount } from "../../domain/money";
import type { LayoutMode } from "../../hooks/useLayoutMode";
import { InsightsScreen } from "./Insights";

let mockDb: TestDatabase;
let mockMode: LayoutMode = "tabs";

// The hooks run their SQL against the in-memory fixture database, and the
// mutations write to it.
jest.mock("@powersync/react", () => ({
  useQuery: (sql: string, parameters: unknown[] = []) => ({
    data: mockDb.prepare(sql).all(parameters),
    isLoading: false,
  }),
  usePowerSync: () => jest.requireActual("../../../test/sqlite").asyncDatabase(mockDb),
}));

jest.mock("../../hooks/useLayoutMode", () => ({
  ...jest.requireActual("../../hooks/useLayoutMode"),
  useLayoutMode: () => mockMode,
}));

const TODAY = "2026-10-24";

const userSettings = {
  id: "s1",
  user_id: "u1",
  currency_code: "EUR",
  time_period: "monthly",
  week_start_day: 1,
  month_start_day: 1,
  year_start_month: 1,
  budget_mode: false,
  carry_over: true,
  hide_future: false,
  show_note: true,
  theme: "light",
  summary_font: "mono",
  icon_style: "filled",
  insights_enabled: true,
};

const categories = [
  { id: "food", user_id: "u1", type: "expense", name: "Groceries", icon: "groceries", color: "#5aa454", sort_order: 0 },
  { id: "music", user_id: "u1", type: "expense", name: "Music", icon: "cart", color: "#2f8fd8", sort_order: 1 },
  { id: "salary", user_id: "u1", type: "income", name: "Salary", icon: "piggy", color: "#3b9d3b", sort_order: 2 },
];

const accounts = [{ id: "wallet", user_id: "u1", name: "Wallet", color: "#8a5a44", sort_order: 0 }];

function card(id: string, kind: string, createdAt: string, action: unknown, status = "open") {
  return {
    id,
    user_id: "u1",
    kind,
    title: `Title ${id}`,
    body: `Body ${id}`,
    fingerprint: `fp-${id}`,
    status,
    action: action === null ? null : JSON.stringify(action),
    created_at: createdAt,
    updated_at: createdAt,
  };
}

const budgetAction = { category_id: "food", amount_minor: 30000 };
const recurringAction = {
  type: "expense",
  category_id: "music",
  account_id: "wallet",
  amount_minor: 1099,
  frequency: "monthly",
  start_date: "2026-11-03",
  name: "Spotify",
};

const cards = [
  card("tip", "tip", "2026-10-20T06:00:00Z", null),
  card("budget", "budget", "2026-10-22T06:02:00Z", budgetAction),
  card("rule", "recurring_rule", "2026-10-21T06:00:00Z", recurringAction),
  card("old", "tip", "2026-10-23T06:00:00Z", null, "dismissed"),
];

const questions = [
  { id: "q-pending", user_id: "u1", category_id: "food", question: "Why is food higher?", status: "pending" },
  {
    id: "q-answered",
    user_id: "u1",
    category_id: "food",
    question: "How much a week?",
    answer: "About 74 EUR a week.",
    action: JSON.stringify({ category_id: "food", amount_minor: 8000 }),
    status: "answered",
    created_at: "2026-10-23T09:00:00Z",
    answered_at: "2026-10-23T09:01:00Z",
  },
  {
    id: "q-failed",
    user_id: "u1",
    category_id: "food",
    question: "Compare with last year",
    status: "failed",
    error: "AI is not available now. Try again later.",
    created_at: "2026-10-19T09:00:00Z",
  },
  { id: "q-music", user_id: "u1", category_id: "music", question: "Is Music fine?", answer: "Yes.", status: "answered", created_at: "2026-10-18T09:00:00Z" },
];

function load(withCards = cards) {
  loadFixture(mockDb, { user_settings: [userSettings], categories, accounts, insights: withCards, insight_questions: questions });
}

beforeEach(() => {
  mockMode = "tabs";
  mockDb = createTestDatabase();
});

afterEach(() => jest.restoreAllMocks());

function row(table: string, id: string) {
  return mockDb.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
}

async function pickCategory(name: string) {
  await fireEvent.press(screen.getByTestId("ask-category"));
  await fireEvent.press(screen.getByTestId(`ask-category-${name}`));
}

describe("InsightsScreen suggestions", () => {
  it("shows the open cards newest first and the last run time", async () => {
    load();
    await render(<InsightsScreen today={TODAY} />);

    const ids = screen.getAllByTestId(/^insight-card-/).map((c) => c.props.testID);
    expect(ids).toEqual(["insight-card-budget", "insight-card-rule", "insight-card-tip"]);
    expect(screen.getByTestId("insights-last-run")).toHaveTextContent(/^Updated /);
    expect(screen.queryByText("Title old")).toBeNull();
  });

  it("shows the buttons of each card kind", async () => {
    load();
    await render(<InsightsScreen today={TODAY} />);

    const tip = within(screen.getByTestId("insight-card-tip"));
    expect(tip.getByRole("button", { name: "Dismiss" })).toBeOnTheScreen();
    expect(tip.getAllByRole("button")).toHaveLength(1);

    const budget = within(screen.getByTestId("insight-card-budget"));
    expect(budget.getByRole("button", { name: "Set budget" })).toBeOnTheScreen();
    expect(budget.getByRole("button", { name: "Dismiss" })).toBeOnTheScreen();

    const rule = within(screen.getByTestId("insight-card-rule"));
    expect(rule.getByRole("button", { name: "Add recurring rule" })).toBeOnTheScreen();
    expect(rule.getByRole("button", { name: "Dismiss" })).toBeOnTheScreen();
  });

  it("opens the accept sheet with the values of a budget card and saves it", async () => {
    load();
    const spy = jest.spyOn(insights, "acceptBudgetCard");
    await render(<InsightsScreen today={TODAY} />);

    await fireEvent.press(within(screen.getByTestId("insight-card-budget")).getByRole("button", { name: "Set budget" }));
    expect(screen.getByText("Budget for Groceries")).toBeOnTheScreen();
    expect(screen.getByTestId("accept-category")).toHaveTextContent("Groceries");
    expect(screen.getByLabelText("Amount").props.value).toBe(amountInputText(30000, "EUR"));

    await fireEvent.changeText(screen.getByLabelText("Amount"), amountInputText(25000, "EUR"));
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Save" })));

    expect(spy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "budget" }), 25000);
    expect(row("insights", "budget")?.status).toBe("accepted");
    expect(mockDb.prepare("SELECT amount_minor FROM budgets WHERE category_id = 'food'").get()).toEqual({ amount_minor: 25000 });
    expect(screen.queryByText("Budget for Groceries")).toBeNull();
  });

  it("opens the accept sheet of a recurring rule card and saves it", async () => {
    load();
    const spy = jest.spyOn(insights, "acceptRecurringCard");
    await render(<InsightsScreen today={TODAY} />);

    await fireEvent.press(within(screen.getByTestId("insight-card-rule")).getByRole("button", { name: "Add recurring rule" }));
    expect(screen.getByLabelText("Name").props.value).toBe("Spotify");
    expect(screen.getByLabelText("Amount").props.value).toBe(amountInputText(1099, "EUR"));
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Save" })));

    expect(spy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "rule" }),
      TODAY,
      { name: "Spotify", amount_minor: 1099, account_id: "wallet" },
    );
    expect(row("insights", "rule")?.status).toBe("accepted");
  });

  it("shows the accept sheet as a centered card on the wide layout", async () => {
    mockMode = "sidebar";
    load();
    await render(<InsightsScreen today={TODAY} />);

    await fireEvent.press(within(screen.getByTestId("insight-card-budget")).getByRole("button", { name: "Set budget" }));
    expect(screen.getByTestId("accept-sheet-card")).toBeOnTheScreen();
  });

  it("dismisses a card", async () => {
    load();
    const spy = jest.spyOn(insights, "dismissCard");
    await render(<InsightsScreen today={TODAY} />);

    await act(async () => fireEvent.press(within(screen.getByTestId("insight-card-tip")).getByRole("button", { name: "Dismiss" })));
    expect(spy).toHaveBeenCalledWith(expect.anything(), "tip");
    expect(row("insights", "tip")?.status).toBe("dismissed");
  });

  it("shows an empty state with no open cards", async () => {
    load([]);
    await render(<InsightsScreen today={TODAY} />);

    expect(screen.getByText("No suggestions yet.")).toBeOnTheScreen();
    expect(screen.getByTestId("insights-last-run")).toHaveTextContent("No run yet");
  });
});

const portfolioCard = { ...card("pf", "tip", "2026-11-02T06:00:00Z", null), source: "portfolio" };
const trade = { id: "t1", user_id: "u1", instrument_id: "i1", side: "buy", date: "2026-10-01", quantity: "2", price: "10.5", fee: "1" };

function loadPortfolio(withCards: Record<string, unknown>[], trades: Record<string, unknown>[] = []) {
  loadFixture(mockDb, { user_settings: [userSettings], categories, accounts, insights: withCards, trades });
}

function runText(at: string) {
  const when = new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `Updated ${when}`;
}

describe("InsightsScreen portfolio", () => {
  it("shows the spending and the portfolio cards in their own sections", async () => {
    loadPortfolio([card("tip", "tip", "2026-10-20T06:00:00Z", null), portfolioCard], [trade]);
    await render(<InsightsScreen today={TODAY} />);

    const spending = within(screen.getByTestId("insights-spending"));
    expect(spending.getByTestId("insight-card-tip")).toBeOnTheScreen();
    expect(spending.queryByTestId("insight-card-pf")).toBeNull();

    expect(screen.getByRole("header", { name: "Portfolio" })).toBeOnTheScreen();
    const portfolio = within(screen.getByTestId("insights-portfolio"));
    expect(portfolio.getByTestId("insight-card-pf")).toBeOnTheScreen();
    expect(portfolio.queryByTestId("insight-card-tip")).toBeNull();
  });

  it("dismisses a portfolio card, which has no accept button", async () => {
    const budgetPortfolioCard = { ...card("pf-b", "budget", "2026-11-01T06:00:00Z", budgetAction), source: "portfolio" };
    loadPortfolio([portfolioCard, budgetPortfolioCard]);
    const spy = jest.spyOn(insights, "dismissCard");
    await render(<InsightsScreen today={TODAY} />);

    expect(within(screen.getByTestId("insight-card-pf-b")).getAllByRole("button")).toHaveLength(1);
    const pf = within(screen.getByTestId("insight-card-pf"));
    expect(pf.getAllByRole("button")).toHaveLength(1);
    await act(async () => fireEvent.press(pf.getByRole("button", { name: "Dismiss" })));
    expect(spy).toHaveBeenCalledWith(expect.anything(), "pf");
    expect(row("insights", "pf")?.status).toBe("dismissed");
  });

  it("has no portfolio section with no trades and no portfolio cards", async () => {
    loadPortfolio([card("tip", "tip", "2026-10-20T06:00:00Z", null)]);
    await render(<InsightsScreen today={TODAY} />);

    expect(screen.queryByRole("header", { name: "Portfolio" })).toBeNull();
    expect(screen.queryByTestId("insights-portfolio-last-run")).toBeNull();
  });

  it("shows an empty portfolio section with trades and no portfolio cards", async () => {
    loadPortfolio([], [trade]);
    await render(<InsightsScreen today={TODAY} />);

    expect(screen.getByRole("header", { name: "Portfolio" })).toBeOnTheScreen();
    expect(screen.getByText("No portfolio suggestions yet. They come each Monday.")).toBeOnTheScreen();
    expect(screen.getByTestId("insights-portfolio-last-run")).toHaveTextContent("No run yet");
  });

  // The portfolio card is from 2026-11-02. A query over both sources shows the newer of the two times on both lines.
  it.each(["2026-10-20T06:00:00Z", "2026-11-05T06:00:00Z"])("shows the last run time of each source, spending at %s", async (spendingAt) => {
    loadPortfolio([card("tip", "tip", spendingAt, null), portfolioCard], [trade]);
    await render(<InsightsScreen today={TODAY} />);

    expect(screen.getByTestId("insights-last-run")).toHaveTextContent(runText(spendingAt));
    expect(screen.getByTestId("insights-portfolio-last-run")).toHaveTextContent(runText("2026-11-02T06:00:00Z"));
  });
});

const NOW = new Date("2026-12-07T12:00:00Z");

const advisorInstruments = [
  { id: "aaa", symbol: "AAA", name: "AAA Test", exchange: "TEST", kind: "stock", quote_currency: "EUR" },
  { id: "bbb", symbol: "BBB", name: "BBB Test", exchange: "TEST", kind: "stock", quote_currency: "EUR" },
];
// AAA is 600 (Core) and BBB 400 (Growth).
const advisorTrades = [
  { id: "ta", user_id: "u1", instrument_id: "aaa", side: "buy", date: "2026-10-01", quantity: "6", price: "100", fee: "0" },
  { id: "tb", user_id: "u1", instrument_id: "bbb", side: "buy", date: "2026-10-01", quantity: "4", price: "100", fee: "0" },
];
const advisorPrices = [
  { id: "pa", instrument_id: "aaa", date: "2026-10-02", close: "100" },
  { id: "pb", instrument_id: "bbb", date: "2026-10-02", close: "100" },
];
const advisorGroups = [
  { id: "g1", user_id: "u1", name: "Core", target_pct: "60", band_pct: "5", sort: 0 },
  { id: "g2", user_id: "u1", name: "Growth", target_pct: "40", band_pct: "5", sort: 1 },
];
const advisorMembers = [
  { id: "m1", user_id: "u1", instrument_id: "aaa", group_id: "g1" },
  { id: "m2", user_id: "u1", instrument_id: "bbb", group_id: "g2" },
];
const advisorRules = [{ id: "r1", user_id: "u1", kind: "max_position_pct", group_id: null, threshold_pct: "65", enabled: 1 }];

function advisorCard(id: string, kind: string, action: unknown) {
  return { ...card(id, kind, "2026-12-07T06:00:00Z", action), source: "advisor" };
}

const advisorCards = [
  advisorCard("trade", "trade", { instrument_id: "aaa", side: "buy", amount_app: "100" }),
  advisorCard("broken", "trade", { instrument_id: "aaa", side: "buy", amount_app: "500" }),
  advisorCard("target", "target_change", { targets: [{ group_id: "g1", target_pct: "50" }, { group_id: "g2", target_pct: "50" }] }),
  advisorCard("rule-edit", "rule_change", { rule_id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: "70", enabled: true }),
  advisorCard("rule-new", "rule_change", { rule_id: null, kind: "max_group_pct", group_id: "g2", threshold_pct: "45", enabled: true }),
];

function loadAdvisor(withCards: Record<string, unknown>[], runs: Record<string, unknown>[] = []) {
  loadFixture(mockDb, {
    user_settings: [userSettings],
    categories,
    accounts,
    insights: withCards,
    instruments: advisorInstruments,
    trades: advisorTrades,
    instrument_prices: advisorPrices,
    portfolio_groups: advisorGroups,
    portfolio_group_members: advisorMembers,
    portfolio_rules: advisorRules,
    advisor_runs: runs,
  });
}

function whenText(at: string) {
  return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

describe("InsightsScreen advisor", () => {
  it("shows the advisor cards with their values and buttons, and hides a trade that the plan no longer passes", async () => {
    loadAdvisor(advisorCards);
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    expect(screen.getByRole("header", { name: "Advisor" })).toBeOnTheScreen();
    const advisor = within(screen.getByTestId("insights-advisor"));
    expect(advisor.queryByTestId("insight-card-broken")).toBeNull();
    expect(screen.getByTestId("insights-spending")).not.toHaveTextContent(/Title broken/);

    const trade = within(advisor.getByTestId("insight-card-trade"));
    expect(trade.getByTestId("advisor-detail")).toHaveTextContent(`Buy AAA · ${formatAmount(10000, "EUR")}`);
    expect(trade.getAllByRole("button").map((b) => b.props.accessibilityLabel)).toEqual(["Dismiss", "Done"]);

    const target = within(advisor.getByTestId("insight-card-target"));
    expect(target.getByTestId("advisor-detail")).toHaveTextContent(/^Core: 60% → 50%\s+Growth: 40% → 50%$/);
    expect(target.getAllByRole("button").map((b) => b.props.accessibilityLabel)).toEqual(["Dismiss", "Accept"]);

    const edit = within(advisor.getByTestId("insight-card-rule-edit"));
    expect(edit.getByTestId("advisor-detail")).toHaveTextContent("Max 65% per position → Max 70% per position");
    expect(edit.getAllByRole("button").map((b) => b.props.accessibilityLabel)).toEqual(["Dismiss", "Accept"]);
    expect(within(advisor.getByTestId("insight-card-rule-new")).getByTestId("advisor-detail")).toHaveTextContent(
      "New rule: Max 45% in Growth",
    );
  });

  it("marks a trade done and accepts a target change and a rule change", async () => {
    loadAdvisor(advisorCards);
    const target = jest.spyOn(advisorData, "acceptTargetChange");
    const rule = jest.spyOn(advisorData, "acceptRuleChange");
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    await act(async () => fireEvent.press(within(screen.getByTestId("insight-card-trade")).getByRole("button", { name: "Done" })));
    expect(row("insights", "trade")?.status).toBe("accepted");
    expect(row("trades", "ta")).toBeDefined();
    expect(mockDb.prepare("SELECT COUNT(*) AS n FROM trades").get()).toEqual({ n: 2 });

    await act(async () => fireEvent.press(within(screen.getByTestId("insight-card-target")).getByRole("button", { name: "Accept" })));
    expect(target).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "target" }));
    expect(row("portfolio_groups", "g1")?.target_pct).toBe("50");

    await act(async () => fireEvent.press(within(screen.getByTestId("insight-card-rule-edit")).getByRole("button", { name: "Accept" })));
    expect(rule).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "rule-edit" }));
    expect(row("portfolio_rules", "r1")?.threshold_pct).toBe("70");
  });

  it("runs the advisor now", async () => {
    loadAdvisor([]);
    const spy = jest.spyOn(advisorData, "runAdvisor");
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    const run = screen.getByRole("button", { name: "Run now" });
    expect(run.props.accessibilityState).toEqual({ disabled: false });
    await act(async () => fireEvent.press(run));
    expect(spy).toHaveBeenCalled();
    expect(mockDb.prepare("SELECT status FROM advisor_runs").all()).toEqual([{ status: "pending" }]);
    // The test useQuery reads the database only on a render.
    await screen.rerender(<InsightsScreen today={TODAY} now={NOW} />);
    expect(screen.getByRole("button", { name: "Run now" }).props.accessibilityState).toEqual({ disabled: true });
  });

  it("turns Run now off while a run is pending", async () => {
    loadAdvisor([], [{ id: "a1", user_id: "u1", status: "pending", created_at: "2026-12-07T11:59:00Z" }]);
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    expect(screen.getByRole("button", { name: "Run now" }).props.accessibilityState).toEqual({ disabled: true });
    expect(screen.getByTestId("advisor-status")).toHaveTextContent("The advisor is running.");
  });

  it("turns Run now off for 6 hours after the last done run and shows a newer failed run's error", async () => {
    const done = { id: "a0", user_id: "u1", status: "done", cards_written: 1 };
    const failed = { id: "a1", user_id: "u1", status: "failed", error: "AI is not available now. Try again later." };
    loadAdvisor(
      [],
      [
        { ...done, created_at: "2026-12-07T09:00:00Z", finished_at: "2026-12-07T10:00:00Z" },
        { ...failed, created_at: "2026-12-07T11:00:00Z", finished_at: "2026-12-07T11:01:00Z" },
      ],
    );
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    expect(screen.getByRole("button", { name: "Run now" }).props.accessibilityState).toEqual({ disabled: true });
    expect(screen.getByTestId("advisor-next")).toHaveTextContent(`Next run possible at ${whenText("2026-12-07T16:00:00Z")}`);
    expect(screen.getByTestId("advisor-status")).toHaveTextContent("AI is not available now. Try again later.");
  });

  it("keeps Run now on after a failed run", async () => {
    const run = { id: "a1", user_id: "u1", status: "failed", error: "AI is not available now. Try again later." };
    loadAdvisor([], [{ ...run, created_at: "2026-12-07T11:00:00Z", finished_at: "2026-12-07T11:01:00Z" }]);
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    expect(screen.getByRole("button", { name: "Run now" }).props.accessibilityState).toEqual({ disabled: false });
    expect(screen.queryByTestId("advisor-next")).toBeNull();
  });

  it("shows a done run with no cards, and Run now is on after 6 hours", async () => {
    const run = { id: "a1", user_id: "u1", status: "done", cards_written: 0 };
    loadAdvisor([], [{ ...run, created_at: "2026-12-07T04:00:00Z", finished_at: "2026-12-07T05:00:00Z" }]);
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    expect(screen.getByTestId("advisor-status")).toHaveTextContent("No valid suggestions this week.");
    expect(screen.getByRole("button", { name: "Run now" }).props.accessibilityState).toEqual({ disabled: false });
    expect(screen.queryByTestId("advisor-next")).toBeNull();
  });

  it("shows that the suggestions are not financial advice", async () => {
    loadAdvisor([]);
    await render(<InsightsScreen today={TODAY} now={NOW} />);

    expect(
      screen.getByText("These suggestions come from an AI. They are not financial advice. Check each one before you trade."),
    ).toBeOnTheScreen();
  });
});

describe("InsightsScreen questions", () => {
  it("asks a question about the selected category and clears the field", async () => {
    load();
    const spy = jest.spyOn(insights, "askQuestion");
    await render(<InsightsScreen today={TODAY} />);

    await pickCategory("Music");
    await fireEvent.changeText(screen.getByLabelText("Question"), "  Where can I save?  ");
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Ask" })));

    expect(spy).toHaveBeenCalledWith(expect.anything(), "music", "  Where can I save?  ");
    expect(screen.getByLabelText("Question").props.value).toBe("");
    expect(mockDb.prepare("SELECT question, status FROM insight_questions WHERE category_id = 'music' AND id != 'q-music'").get()).toEqual({
      question: "Where can I save?",
      status: "pending",
    });
  });

  it("shows pending, answered and failed questions of the category, and asks a failed one again", async () => {
    load();
    const spy = jest.spyOn(insights, "askQuestion");
    await render(<InsightsScreen today={TODAY} />);
    await pickCategory("Groceries");

    expect(within(screen.getByTestId("question-q-pending")).getByText("Waiting for answer")).toBeOnTheScreen();
    expect(within(screen.getByTestId("question-q-answered")).getByText("About 74 EUR a week.")).toBeOnTheScreen();
    const failed = within(screen.getByTestId("question-q-failed"));
    expect(failed.getByText("AI is not available now. Try again later.")).toBeOnTheScreen();
    expect(screen.queryByTestId("question-q-music")).toBeNull();

    await act(async () => fireEvent.press(failed.getByRole("button", { name: "Ask again" })));
    expect(spy).toHaveBeenCalledWith(expect.anything(), "food", "Compare with last year");
  });

  it("shows an inline accept card for an answer with an action", async () => {
    load();
    const spy = jest.spyOn(insights, "acceptBudgetCard");
    await render(<InsightsScreen today={TODAY} />);
    await pickCategory("Groceries");

    const answered = within(screen.getByTestId("question-q-answered"));
    expect(answered.getByTestId("answer-action")).toHaveTextContent(/Groceries/);
    await fireEvent.press(answered.getByRole("button", { name: "Set budget" }));
    expect(screen.getByLabelText("Amount").props.value).toBe(amountInputText(8000, "EUR"));
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Save" })));

    expect(spy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "q-answered", kind: "budget" }), 8000);
    expect(mockDb.prepare("SELECT amount_minor FROM budgets WHERE category_id = 'food'").get()).toEqual({ amount_minor: 8000 });
    expect(screen.queryByTestId("answer-action")).toBeNull();
  });
});
