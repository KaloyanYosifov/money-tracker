import { readFileSync } from "fs";
import { join } from "path";
import { fromFixed, toFixed } from "./decimal";
import { buildPlan, checkTrade, withTrade, worseBreaches, type PlanExtra, type PlanInput, type PlanTrade, type RuleKind } from "./plan";

type Text = string | null;

type VectorInput = {
  holdings: {
    instrument_id: string;
    symbol: string;
    kind: string;
    quantity: string;
    close: Text;
    rate: Text;
    value_app: Text;
    cost_app: Text;
  }[];
  groups: { id: string; name: string; target_pct: string; band_pct: string; buy_instrument_id: Text; sort: number }[];
  members: Record<string, string>;
  rules: { id: string; kind: RuleKind; group_id: Text; threshold_pct: string; enabled: boolean }[];
  extra?:
    | { kind: "trade"; instrument_id: string; side: "buy" | "sell"; amount_app: string }
    | { kind: "cash"; amount_app: string };
};

type VectorTrade = { instrument_id: string; side: "buy" | "sell"; amount_app: string };

function fixed(text: string): bigint {
  const value = toFixed(text);
  if (value === null) throw new Error(`bad decimal ${text}`);
  return value;
}

function maybe(text: Text): bigint | null {
  return text === null ? null : fixed(text);
}

function planInput(v: VectorInput): PlanInput {
  let extra: PlanExtra | undefined;
  if (v.extra?.kind === "trade") extra = { ...v.extra, amount_app: fixed(v.extra.amount_app) };
  if (v.extra?.kind === "cash") extra = { kind: "cash", amount_app: fixed(v.extra.amount_app) };
  return {
    holdings: v.holdings.map((h) => ({
      ...h,
      quantity: fixed(h.quantity),
      close: maybe(h.close),
      rate: maybe(h.rate),
      value_app: maybe(h.value_app),
      cost_app: maybe(h.cost_app),
    })),
    groups: v.groups.map((g) => ({ ...g, target_pct: fixed(g.target_pct), band_pct: fixed(g.band_pct) })),
    members: v.members,
    rules: v.rules.map((r) => ({ ...r, threshold_pct: fixed(r.threshold_pct) })),
    extra,
  };
}

function planTrade(t: VectorTrade): PlanTrade {
  return { ...t, amount_app: fixed(t.amount_app) };
}

/** Converts each bigint to its fromFixed text, so that the output compares to the JSON vectors. */
function texts(value: unknown): unknown {
  if (typeof value === "bigint") return fromFixed(value);
  if (Array.isArray(value)) return value.map(texts);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, texts(v)]));
  }
  return value;
}

const vectors = JSON.parse(readFileSync(join(__dirname, "../../../testdata/plan-vectors.json"), "utf8")) as {
  plan: { name: string; input: VectorInput; expect: unknown }[];
  trade_check: { name: string; input: VectorInput; trade: VectorTrade; expect: string }[];
};

describe("shared plan vectors", () => {
  it.each(vectors.plan.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(texts(buildPlan(planInput(c.input)))).toEqual(c.expect);
  });
});

describe("shared trade check vectors", () => {
  it.each(vectors.trade_check.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(checkTrade(planInput(c.input), planTrade(c.trade))).toBe(c.expect);
  });
});

describe("buildPlan", () => {
  it("returns a zero total, no orders and no breaches for an empty input", () => {
    const plan = buildPlan({ holdings: [], groups: [], members: {}, rules: [] });
    if ("error" in plan) throw new Error(plan.error);
    expect(plan.total_app).toBe(0n);
    expect(plan.orders).toEqual([]);
    expect(plan.breaches).toEqual([]);
  });
});

describe("withTrade", () => {
  const input = planInput(vectors.trade_check[0].input);
  const first = input.holdings[0];

  it("adds a buy to the value and the cost of the holding", () => {
    const after = withTrade(input, { instrument_id: first.instrument_id, side: "buy", amount_app: fixed("100") });
    const holding = after?.holdings.find((h) => h.instrument_id === first.instrument_id);
    expect(holding?.value_app).toBe((first.value_app ?? 0n) + fixed("100"));
    expect(holding?.cost_app).toBe((first.cost_app ?? 0n) + fixed("100"));
  });

  it("returns null for a sell of more than the value", () => {
    const amount = (first.value_app ?? 0n) + fixed("1");
    expect(withTrade(input, { instrument_id: first.instrument_id, side: "sell", amount_app: amount })).toBeNull();
  });
});

describe("worseBreaches", () => {
  const rule = { id: "r-1", kind: "max_position_pct" as const, group_id: null, threshold_pct: fixed("10"), enabled: true };
  const holding = (id: string, value: string) => ({
    instrument_id: id,
    symbol: id,
    kind: "stock",
    quantity: fixed("1"),
    close: fixed(value),
    rate: fixed("1"),
    value_app: fixed(value),
    cost_app: fixed(value),
  });
  const input: PlanInput = { holdings: [holding("a", "700"), holding("b", "300")], groups: [], members: {}, rules: [rule] };

  it("returns only the breach that the trade makes worse", () => {
    const before = buildPlan(input);
    const after = buildPlan({ ...input, extra: { kind: "trade", instrument_id: "b", side: "buy", amount_app: fixed("100") } });
    if ("error" in before || "error" in after) throw new Error("oversell");
    expect(after.breaches.map((b) => b.subject)).toEqual(["a", "b"]);
    expect(worseBreaches(before, after, "buy").map((b) => b.subject)).toEqual(["b"]);
  });
});
