import { fireEvent, render, screen, within } from "@testing-library/react-native";

import type { GroupRow, MemberRow, RuleRow } from "../../data/plan";
import type { Portfolio, PortfolioHolding } from "../../data/portfolio";
import { SCALE, toFixed } from "../../domain/decimal";
import { PlanScreen } from "./Plan";

const f = (text: string) => {
  const value = toFixed(text);
  if (value === null) throw new Error(text);
  return value;
};

function holding(instrumentId: string, symbol: string, quantity: string, cost: string): PortfolioHolding {
  const value = f(quantity) * 10n;
  return {
    instrumentId,
    symbol,
    name: `${symbol} Test`,
    exchange: "TEST",
    kind: "stock",
    quoteCurrency: "EUR",
    quantity: f(quantity),
    cost: f(cost),
    fees: 0n,
    close: f("10"),
    closeDate: "2026-10-30",
    value,
    openProfit: value - f(cost),
    realized: 0n,
    app: { value, cost: f(cost), openProfit: value - f(cost), realized: 0n },
    rate: SCALE,
    lastFetchedAt: null,
    failed: false,
    prices: [],
  };
}

// AAA is 70% (Core), BBB 20% (Growth) and CCC 10% (no group) of 1000.
const mockPortfolio: Portfolio = {
  holdings: [holding("aaa", "AAA", "70", "600"), holding("bbb", "BBB", "20", "200"), holding("ccc", "CCC", "10", "100")],
  totals: { value: f("1000"), cost: f("900"), openProfit: f("100"), realized: 0n },
  series: [],
};

const core: GroupRow = { id: "g1", name: "Core", target_pct: "60", band_pct: "5", buy_instrument_id: null, sort: 0 };
const growth: GroupRow = { id: "g2", name: "Growth", target_pct: "40", band_pct: "5", buy_instrument_id: null, sort: 1 };

let mockGroups: GroupRow[] = [];
let mockMembers: MemberRow[] = [];
let mockRules: RuleRow[] = [];
jest.mock("@powersync/react", () => ({
  useQuery: (sql: string) => {
    if (sql.includes("FROM portfolio_groups")) return { data: mockGroups, isLoading: false };
    if (sql.includes("FROM portfolio_group_members")) return { data: mockMembers, isLoading: false };
    if (sql.includes("FROM portfolio_rules")) return { data: mockRules, isLoading: false };
    return { data: [{ id: "s1", currency_code: "EUR", theme: "light" }], isLoading: false };
  },
}));

jest.mock("../../data/portfolio", () => ({
  usePortfolio: () => ({ data: mockPortfolio, isLoading: false }),
}));

beforeEach(() => {
  mockGroups = [core, growth];
  mockMembers = [
    { id: "m1", instrument_id: "aaa", group_id: "g1" },
    { id: "m2", instrument_id: "bbb", group_id: "g2" },
  ];
  mockRules = [{ id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: "80", enabled: 1 }];
});

async function renderPlan() {
  const props = {
    onBack: jest.fn(),
    onAddGroup: jest.fn(),
    onOpenGroup: jest.fn(),
    onAddRule: jest.fn(),
    onOpenRule: jest.fn(),
    onCheckTrade: jest.fn(),
  };
  await render(<PlanScreen locale="en-GB" {...props} />);
  return props;
}

describe("PlanScreen", () => {
  it("shows each group with its weight, target and drift, and the Ungrouped row", async () => {
    await renderPlan();

    const coreRow = within(screen.getByTestId("plan-group-g1"));
    expect(coreRow.getByText("Core")).toBeOnTheScreen();
    expect(coreRow.getByText("Weight 70.00% · Target 60% · Drift +10.00%")).toBeOnTheScreen();
    expect(within(screen.getByTestId("plan-group-g2")).getByText("Weight 20.00% · Target 40% · Drift -20.00%")).toBeOnTheScreen();
    const ungrouped = within(screen.getByTestId("plan-group-ungrouped"));
    expect(ungrouped.getByText("Ungrouped")).toBeOnTheScreen();
    expect(ungrouped.getByText("Weight 10.00%")).toBeOnTheScreen();
  });

  it("shows the rebalance orders with side, symbol, quantity and amount", async () => {
    await renderPlan();

    const sell = within(screen.getByTestId("plan-order-aaa"));
    expect(sell.getByText("Sell AAA")).toBeOnTheScreen();
    expect(sell.getByText("10 shares")).toBeOnTheScreen();
    expect(sell.getByText("€100.00")).toBeOnTheScreen();
    const buy = within(screen.getByTestId("plan-order-bbb"));
    expect(buy.getByText("Buy BBB")).toBeOnTheScreen();
    expect(buy.getByText("20 shares")).toBeOnTheScreen();
    expect(buy.getByText("€200.00")).toBeOnTheScreen();
  });

  it("shows the rule list", async () => {
    const { onOpenRule } = await renderPlan();

    const rule = within(screen.getByTestId("plan-rule-r1"));
    expect(rule.getByText("Max 80% per position")).toBeOnTheScreen();
    expect(rule.getByText("OK")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("plan-rule-r1"));
    expect(onOpenRule).toHaveBeenCalledWith("r1");
  });

  it("shows Broken and the subject symbol for a broken rule", async () => {
    mockRules = [{ id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: "50", enabled: 1 }];
    await renderPlan();

    const rule = within(screen.getByTestId("plan-rule-r1"));
    expect(rule.getByText("Broken")).toBeOnTheScreen();
    expect(rule.getByText("AAA 70.00%")).toBeOnTheScreen();
  });

  it("shows no orders when the targets do not add up to 100", async () => {
    mockGroups = [core, { ...growth, target_pct: "30" }];
    await renderPlan();

    expect(screen.getByText("Targets add up to 90%. Set them to 100% to see orders.")).toBeOnTheScreen();
    expect(screen.queryByTestId(/^plan-order-/)).toBeNull();
  });

  it("opens a group, the forms and the trade check", async () => {
    const { onOpenGroup, onAddGroup, onAddRule, onCheckTrade } = await renderPlan();

    await fireEvent.press(screen.getByTestId("plan-group-g1"));
    expect(onOpenGroup).toHaveBeenCalledWith("g1");
    await fireEvent.press(screen.getByRole("button", { name: "Add group" }));
    expect(onAddGroup).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Add rule" }));
    expect(onAddRule).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Check a trade" }));
    expect(onCheckTrade).toHaveBeenCalled();
  });

  it("shows buy-only orders for an amount to invest, and the rebalance orders without one", async () => {
    await renderPlan();

    // 1500 after the cash: Core is 200 short of 60% and Growth 400 short of 40%, so 500 splits 1:2.
    await fireEvent.changeText(screen.getByLabelText("Invest an amount"), "500");

    const core = within(screen.getByTestId("plan-order-aaa"));
    expect(core.getByText("Buy AAA")).toBeOnTheScreen();
    expect(core.getByText("16 shares")).toBeOnTheScreen();
    expect(core.getByText("€160.00")).toBeOnTheScreen();
    const growth = within(screen.getByTestId("plan-order-bbb"));
    expect(growth.getByText("Buy BBB")).toBeOnTheScreen();
    expect(growth.getByText("33 shares")).toBeOnTheScreen();
    expect(growth.getByText("€330.00")).toBeOnTheScreen();
    expect(screen.queryByText(/^Sell /)).toBeNull();

    await fireEvent.changeText(screen.getByLabelText("Invest an amount"), "");

    expect(within(screen.getByTestId("plan-order-aaa")).getByText("Sell AAA")).toBeOnTheScreen();
  });
});
