import { SCALE, toFixed } from "../domain/decimal";
import type { Portfolio, PortfolioHolding } from "./portfolio";
import { planInput, type GroupRow, type MemberRow, type RuleRow } from "./plan";

function fixed(text: string): bigint {
  const value = toFixed(text);
  if (value === null) throw new Error(`bad decimal ${text}`);
  return value;
}

function holding(fields: Partial<PortfolioHolding> & Pick<PortfolioHolding, "instrumentId" | "symbol">): PortfolioHolding {
  return {
    name: `${fields.symbol} Test`,
    exchange: "TEST",
    kind: "stock",
    quoteCurrency: "EUR",
    quantity: fixed("10"),
    cost: fixed("900"),
    fees: 0n,
    close: fixed("100"),
    closeDate: "2026-10-15",
    value: fixed("1000"),
    openProfit: fixed("100"),
    realized: 0n,
    app: { value: fixed("1000"), cost: fixed("900"), openProfit: fixed("100"), realized: 0n },
    rate: SCALE,
    lastFetchedAt: null,
    failed: false,
    prices: [],
    ...fields,
  };
}

const portfolio: Portfolio = {
  holdings: [
    holding({ instrumentId: "aaa", symbol: "AAA" }),
    holding({
      instrumentId: "bbb",
      symbol: "BBB",
      kind: "crypto",
      quoteCurrency: "USD",
      quantity: fixed("0.5"),
      close: fixed("2200"),
      rate: fixed("1.1"),
      app: { value: fixed("1000"), cost: fixed("800"), openProfit: fixed("200"), realized: 0n },
    }),
    holding({ instrumentId: "ccc", symbol: "CCC", close: null, rate: null, app: { value: null, cost: null, openProfit: null, realized: 0n } }),
  ],
  totals: { value: 0n, cost: 0n, openProfit: 0n, realized: 0n },
  series: [],
};

const groups: GroupRow[] = [{ id: "g1", name: "Core", target_pct: "60", band_pct: "5", buy_instrument_id: "aaa", sort: 0 }];
const members: MemberRow[] = [{ id: "m1", instrument_id: "aaa", group_id: "g1" }];
const rules: RuleRow[] = [
  { id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: "10.5", enabled: 1 },
  { id: "r2", kind: "max_group_pct", group_id: "g1", threshold_pct: "70", enabled: 0 },
];

describe("planInput", () => {
  it("maps the holdings, groups, members and rules to the engine input", () => {
    expect(planInput(portfolio, groups, members, rules)).toEqual({
      holdings: [
        {
          instrument_id: "aaa",
          symbol: "AAA",
          kind: "stock",
          quantity: fixed("10"),
          close: fixed("100"),
          rate: SCALE,
          value_app: fixed("1000"),
          cost_app: fixed("900"),
        },
        {
          instrument_id: "bbb",
          symbol: "BBB",
          kind: "crypto",
          quantity: fixed("0.5"),
          close: fixed("2200"),
          rate: fixed("1.1"),
          value_app: fixed("1000"),
          cost_app: fixed("800"),
        },
        { instrument_id: "ccc", symbol: "CCC", kind: "stock", quantity: fixed("10"), close: null, rate: null, value_app: null, cost_app: null },
      ],
      groups: [{ id: "g1", name: "Core", target_pct: fixed("60"), band_pct: fixed("5"), buy_instrument_id: "aaa", sort: 0 }],
      members: { aaa: "g1" },
      rules: [
        { id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: fixed("10.5"), enabled: true },
        { id: "r2", kind: "max_group_pct", group_id: "g1", threshold_pct: fixed("70"), enabled: false },
      ],
    });
  });
});
