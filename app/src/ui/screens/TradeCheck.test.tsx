import { fireEvent, render, screen, within } from "@testing-library/react-native";

import type { GroupRow, MemberRow, RuleRow } from "../../data/plan";
import type { Portfolio, PortfolioHolding } from "../../data/portfolio";
import { SCALE, toFixed } from "../../domain/decimal";
import { TradeCheck } from "./TradeCheck";

const f = (text: string) => {
  const value = toFixed(text);
  if (value === null) throw new Error(text);
  return value;
};

function holding(instrumentId: string, symbol: string, quantity: string): PortfolioHolding {
  const value = f(quantity) * 10n;
  return {
    instrumentId,
    symbol,
    name: `${symbol} Test`,
    exchange: "TEST",
    kind: "stock",
    quoteCurrency: "EUR",
    quantity: f(quantity),
    cost: value,
    fees: 0n,
    close: f("10"),
    closeDate: "2026-10-30",
    value,
    openProfit: 0n,
    realized: 0n,
    app: { value, cost: value, openProfit: 0n, realized: 0n },
    rate: SCALE,
    lastFetchedAt: null,
    failed: false,
    prices: [],
  };
}

// AAA is 700 (Core), BBB 200 (Growth) and CCC 100 (no group).
const mockPortfolio: Portfolio = {
  holdings: [holding("aaa", "AAA", "70"), holding("bbb", "BBB", "20"), holding("ccc", "CCC", "10")],
  totals: { value: f("1000"), cost: f("1000"), openProfit: 0n, realized: 0n },
  series: [],
};
const mockGroups: GroupRow[] = [
  { id: "g1", name: "Core", target_pct: "60", band_pct: "5", buy_instrument_id: null, sort: 0 },
  { id: "g2", name: "Growth", target_pct: "40", band_pct: "5", buy_instrument_id: "ddd", sort: 1 },
];
const mockMembers: MemberRow[] = [
  { id: "m1", instrument_id: "aaa", group_id: "g1" },
  { id: "m2", instrument_id: "bbb", group_id: "g2" },
];
const mockRules: RuleRow[] = [{ id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: "75", enabled: 1 }];
const mockInstruments = [
  { id: "aaa", symbol: "AAA" },
  { id: "bbb", symbol: "BBB" },
  { id: "ccc", symbol: "CCC" },
  { id: "ddd", symbol: "DDD" },
];

const mockExecute = jest.fn();
jest.mock("@powersync/react", () => ({
  useQuery: (sql: string) => {
    if (sql.includes("FROM portfolio_groups")) return { data: mockGroups, isLoading: false };
    if (sql.includes("FROM portfolio_group_members")) return { data: mockMembers, isLoading: false };
    if (sql.includes("FROM portfolio_rules")) return { data: mockRules, isLoading: false };
    if (sql.includes("FROM instruments")) return { data: mockInstruments, isLoading: false };
    return { data: [{ id: "s1", currency_code: "EUR", theme: "light" }], isLoading: false };
  },
  usePowerSync: () => ({ execute: mockExecute, writeTransaction: mockExecute }),
}));

jest.mock("../../data/portfolio", () => ({
  usePortfolio: () => ({ data: mockPortfolio, isLoading: false }),
}));

async function enterTrade(symbol: string, side: "Buy" | "Sell", amount: string) {
  await fireEvent.press(screen.getByTestId("check-asset"));
  await fireEvent.press(screen.getByTestId(`check-asset-option-${symbol}`));
  await fireEvent.press(screen.getByRole("tab", { name: side }));
  await fireEvent.changeText(screen.getByLabelText("Amount (EUR)"), amount);
}

beforeEach(() => mockExecute.mockReset());

describe("TradeCheck", () => {
  it("offers the holdings and the buy assets of the groups", async () => {
    await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

    await fireEvent.press(screen.getByTestId("check-asset"));

    expect(screen.getAllByRole("radio").map((o) => o.props.accessibilityLabel)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });

  it("shows the new group weights and each breach of the trade", async () => {
    await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

    await enterTrade("AAA", "Buy", "300");

    expect(within(screen.getByTestId("plan-group-g1")).getByText("Weight 76.92% · Target 60% · Drift +16.92%")).toBeOnTheScreen();
    expect(screen.getByText("Max 75% per position: AAA becomes 76.92%")).toBeOnTheScreen();
    expect(screen.queryByText("This trade obeys your rules.")).toBeNull();
  });

  it("says that a trade with no breach obeys the rules", async () => {
    await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

    await enterTrade("BBB", "Buy", "100");

    expect(screen.getByText("This trade obeys your rules.")).toBeOnTheScreen();
  });

  it("says when a sell is above the value held, and saves nothing", async () => {
    await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

    await enterTrade("CCC", "Sell", "200");

    expect(screen.getByText("You hold less than this.")).toBeOnTheScreen();
    expect(screen.queryByTestId("plan-group-g1")).toBeNull();
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("does not count a breach that the trade does not make worse", async () => {
    mockRules[0] = { ...mockRules[0], threshold_pct: "65" };
    try {
      await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

      // AAA already breaks the 65% limit, and the buy makes it smaller.
      await enterTrade("CCC", "Buy", "10");

      expect(screen.getByText("This trade obeys your rules.")).toBeOnTheScreen();
      expect(screen.queryByText(/^Max 65% per position: AAA/)).toBeNull();
    } finally {
      mockRules[0] = { ...mockRules[0], threshold_pct: "75" };
    }
  });

  it("says when a trade moves its group further outside the band", async () => {
    await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

    await enterTrade("AAA", "Buy", "50");

    expect(screen.getByText("Core moves further outside its band.")).toBeOnTheScreen();
    expect(screen.queryByText("This trade obeys your rules.")).toBeNull();
  });

  it("says when the value of the asset is unknown", async () => {
    const unknown = holding("eee", "EEE", "5");
    mockPortfolio.holdings.push({ ...unknown, close: null, value: null, app: { ...unknown.app, value: null } });
    mockInstruments.push({ id: "eee", symbol: "EEE" });
    try {
      await render(<TradeCheck locale="en-GB" onClose={jest.fn()} />);

      await enterTrade("EEE", "Sell", "10");

      expect(screen.getByText("The price of this asset is unknown.")).toBeOnTheScreen();
      expect(screen.queryByText("This trade obeys your rules.")).toBeNull();
    } finally {
      mockPortfolio.holdings.pop();
      mockInstruments.pop();
    }
  });
});
