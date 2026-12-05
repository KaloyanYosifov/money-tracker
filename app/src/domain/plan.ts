// The plan engine: weights, drift, rebalance orders and rule breaches. api/internal/portfolio/plan.go is
// the Go copy, and testdata/plan-vectors.json keeps the two equal. All amounts are fixed values of decimal.ts.

import { SCALE, div, mul } from "./decimal";

export type RuleKind = "max_position_pct" | "max_group_pct" | "max_trade_pct" | "stop_loss_pct";
export type Side = "buy" | "sell";

export interface PlanHolding {
  instrument_id: string;
  symbol: string;
  kind: string;
  quantity: bigint;
  /** In the quote currency. */
  close: bigint | null;
  /** Quote units for one app unit. */
  rate: bigint | null;
  value_app: bigint | null;
  cost_app: bigint | null;
}

export interface PlanGroup {
  id: string;
  name: string;
  target_pct: bigint;
  band_pct: bigint;
  buy_instrument_id: string | null;
  sort: number;
}

export interface PlanRule {
  id: string;
  kind: RuleKind;
  group_id: string | null;
  threshold_pct: bigint;
  enabled: boolean;
}

export interface PlanTrade {
  instrument_id: string;
  side: Side;
  amount_app: bigint;
}

export type PlanExtra = ({ kind: "trade" } & PlanTrade) | { kind: "cash"; amount_app: bigint };

export interface PlanInput {
  holdings: PlanHolding[];
  groups: PlanGroup[];
  /** instrument_id to group_id. */
  members: Record<string, string>;
  rules: PlanRule[];
  extra?: PlanExtra | null;
}

export interface PlanHoldingRow {
  instrument_id: string;
  value_app: bigint | null;
  weight_pct: bigint | null;
}

export interface PlanGroupRow {
  /** Null for Ungrouped. */
  group_id: string | null;
  value_app: bigint;
  weight_pct: bigint | null;
  target_pct: bigint | null;
  drift_pct: bigint | null;
  outside_band: boolean;
}

export interface PlanOrder {
  instrument_id: string;
  side: Side;
  amount_app: bigint;
  quantity: bigint;
}

export interface PlanBreach {
  rule_id: string;
  kind: RuleKind;
  /** An instrument id, a group id or "trade". */
  subject: string;
  value_pct: bigint;
  threshold_pct: bigint;
}

export interface PlanOutput {
  total_app: bigint;
  holdings: PlanHoldingRow[];
  groups: PlanGroupRow[];
  targets_ok: boolean;
  orders: PlanOrder[];
  breaches: PlanBreach[];
  warnings: string[];
}

const HUNDRED = 100n * SCALE;
const CRYPTO_STEP = SCALE / 10n ** 8n;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function abs(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function percent(part: bigint, whole: bigint): bigint | null {
  return whole === 0n ? null : div(mul(part, HUNDRED), whole);
}

/** Applies rule 2: the extra trade changes the value of its asset. The cost moves with it, so that the loss percent stays meaningful. */
function applyTrade(holdings: PlanHolding[], trade: PlanTrade): PlanHolding[] | null {
  const index = holdings.findIndex((h) => h.instrument_id === trade.instrument_id);
  const amount = trade.amount_app;
  if (index < 0) {
    if (trade.side === "sell") return null;
    const added = { instrument_id: trade.instrument_id, symbol: "", kind: "", quantity: 0n, close: null, rate: null };
    return [...holdings, { ...added, value_app: amount, cost_app: amount }];
  }
  const h = holdings[index];
  let value = h.value_app;
  let cost = h.cost_app;
  if (trade.side === "buy") {
    value = value === null ? null : value + amount;
    cost = cost === null ? null : cost + amount;
  } else if (value !== null) {
    if (amount > value) return null;
    const left = value - amount;
    if (cost !== null && value !== 0n) cost = div(mul(cost, left), value);
    value = left;
  }
  const out = [...holdings];
  out[index] = { ...h, value_app: value, cost_app: cost };
  return out;
}

export function buildPlan(input: PlanInput): PlanOutput | { error: "oversell" } {
  const extra = input.extra ?? null;
  const totalOf = (list: PlanHolding[]) => list.reduce((sum, h) => sum + (h.value_app ?? 0n), 0n);
  const totalBefore = totalOf(input.holdings);
  let holdings = input.holdings;
  if (extra?.kind === "trade") {
    const changed = applyTrade(holdings, extra);
    if (changed === null) return { error: "oversell" };
    holdings = changed;
  }
  const total = totalOf(holdings);
  const warnings: string[] = [];

  const weightOf = new Map<string, bigint | null>();
  const holdingRows = holdings.map((h) => {
    const weight = h.value_app === null ? null : percent(h.value_app, total);
    weightOf.set(h.instrument_id, weight);
    return { instrument_id: h.instrument_id, value_app: h.value_app, weight_pct: weight };
  });

  const groups = [...input.groups].sort((a, b) => a.sort - b.sort || compare(a.name, b.name) || compare(a.id, b.id));
  const groupIds = new Set(groups.map((g) => g.id));
  // A buy asset without a member row counts in its group, as checkTrade expects.
  const groupOf = (h: PlanHolding) => {
    const id = input.members[h.instrument_id];
    if (id !== undefined && groupIds.has(id)) return id;
    return groups.find((g) => g.buy_instrument_id === h.instrument_id)?.id ?? null;
  };
  const membersOf = (groupId: string | null) => holdings.filter((h) => groupOf(h) === groupId);
  const valueOf = (list: PlanHolding[]) => list.reduce((sum, h) => sum + (h.value_app ?? 0n), 0n);

  const groupRows: PlanGroupRow[] = groups.map((g) => {
    const value = valueOf(membersOf(g.id));
    const weight = percent(value, total);
    const drift = weight === null ? null : weight - g.target_pct;
    return {
      group_id: g.id,
      value_app: value,
      weight_pct: weight,
      target_pct: g.target_pct,
      drift_pct: drift,
      outside_band: drift !== null && abs(drift) > g.band_pct,
    };
  });
  const ungrouped = membersOf(null);
  const ungroupedValue = valueOf(ungrouped);
  groupRows.push({
    group_id: null,
    value_app: ungroupedValue,
    weight_pct: percent(ungroupedValue, total),
    target_pct: null,
    drift_pct: null,
    outside_band: false,
  });

  const targetSum = groups.reduce((sum, g) => sum + g.target_pct, 0n);
  const targetsOk = groups.length > 0 && targetSum === HUNDRED;
  if (groups.length > 0 && !targetsOk) warnings.push("targets_sum");
  for (const h of holdings) if (h.value_app === null) warnings.push(`unknown_value:${h.symbol}`);

  const orders: PlanOrder[] = [];
  const addOrder = (h: PlanHolding, side: Side, amount: bigint) => {
    if (h.close === null || h.rate === null || h.close === 0n || h.rate === 0n) return;
    let quantity = div(mul(amount, h.rate), h.close);
    if (h.kind === "stock" || h.kind === "etf") {
      quantity = (quantity / SCALE) * SCALE;
      amount = div(mul(quantity, h.close), h.rate);
    } else if (h.kind === "crypto") {
      quantity = (quantity / CRYPTO_STEP) * CRYPTO_STEP;
    }
    if (quantity <= 0n) return;
    orders.push({ instrument_id: h.instrument_id, side, amount_app: amount, quantity });
  };
  const buy = (g: PlanGroup, amount: bigint) => {
    let target = g.buy_instrument_id;
    if (target === null) {
      const largest = [...membersOf(g.id)].sort((a, b) => {
        if (a.value_app === null || b.value_app === null) {
          if (a.value_app !== b.value_app) return a.value_app === null ? 1 : -1;
        } else if (a.value_app !== b.value_app) {
          return a.value_app > b.value_app ? -1 : 1;
        }
        return compare(a.instrument_id, b.instrument_id);
      })[0];
      target = largest?.instrument_id ?? null;
    }
    if (target === null) {
      warnings.push(`no_buy_asset:${g.id}`);
      return;
    }
    const h = holdings.find((x) => x.instrument_id === target);
    if (h) addOrder(h, "buy", amount);
    else warnings.push(`no_price:${target}`);
  };
  const sell = (g: PlanGroup, amount: bigint, groupValue: bigint) => {
    for (const h of membersOf(g.id)) {
      if (h.value_app === null || h.value_app <= 0n) continue;
      addOrder(h, "sell", div(mul(amount, h.value_app), groupValue));
    }
  };

  if (targetsOk) {
    if (extra?.kind === "cash") {
      const after = total + extra.amount_app;
      const deltas = groups.map((g, i) => div(mul(g.target_pct, after), HUNDRED) - groupRows[i].value_app);
      const positive = deltas.reduce((sum, d) => (d > 0n ? sum + d : sum), 0n);
      groups.forEach((g, i) => {
        if (deltas[i] > 0n) buy(g, div(mul(extra.amount_app, deltas[i]), positive));
      });
    } else {
      groups.forEach((g, i) => {
        const row = groupRows[i];
        if (!row.outside_band) return;
        const delta = div(mul(g.target_pct, total), HUNDRED) - row.value_app;
        if (delta > 0n) buy(g, delta);
        if (delta < 0n) sell(g, -delta, row.value_app);
      });
    }
  }
  if (ungrouped.length > 0) warnings.push("ungrouped");

  const symbolOf = new Map(holdings.map((h) => [h.instrument_id, h.symbol]));
  orders.sort(
    (a, b) =>
      (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1) ||
      compare(symbolOf.get(a.instrument_id) ?? "", symbolOf.get(b.instrument_id) ?? "") ||
      compare(a.instrument_id, b.instrument_id),
  );

  const breaches: PlanBreach[] = [];
  for (const rule of input.rules) {
    if (!rule.enabled) continue;
    const add = (subject: string, value: bigint) =>
      breaches.push({ rule_id: rule.id, kind: rule.kind, subject, value_pct: value, threshold_pct: rule.threshold_pct });
    const scoped = rule.group_id === null ? holdings : membersOf(rule.group_id);
    if (rule.kind === "max_position_pct") {
      for (const h of scoped) {
        const weight = weightOf.get(h.instrument_id) ?? null;
        if (weight !== null && weight > rule.threshold_pct) add(h.instrument_id, weight);
      }
    } else if (rule.kind === "max_group_pct") {
      const row = groupRows.find((r) => r.group_id !== null && r.group_id === rule.group_id);
      if (row && row.weight_pct !== null && row.weight_pct > rule.threshold_pct) add(row.group_id as string, row.weight_pct);
    } else if (rule.kind === "stop_loss_pct") {
      for (const h of scoped) {
        if (h.value_app === null || h.cost_app === null || h.cost_app <= 0n) continue;
        const loss = div(mul(h.value_app - h.cost_app, HUNDRED), h.cost_app);
        if (loss <= -rule.threshold_pct) add(h.instrument_id, loss);
      }
    } else if (rule.kind === "max_trade_pct" && extra?.kind === "trade") {
      const share = percent(extra.amount_app, totalBefore);
      if (share !== null && share > rule.threshold_pct) add("trade", share);
    }
  }
  breaches.sort((a, b) => compare(a.rule_id, b.rule_id) || compare(a.subject, b.subject));

  return {
    total_app: total,
    holdings: holdingRows,
    groups: groupRows,
    targets_ok: targetsOk,
    orders,
    breaches,
    warnings,
  };
}

/** The input with the trade applied to its holding, as if the trade were done. Null for an oversell. */
export function withTrade(input: PlanInput, trade: PlanTrade): PlanInput | null {
  const holdings = applyTrade(input.holdings, trade);
  return holdings === null ? null : { ...input, holdings, extra: null };
}

/** The breaches after a trade that are new or worse than before it. */
export function worseBreaches(before: PlanOutput, after: PlanOutput, side: Side): PlanBreach[] {
  return after.breaches.filter((b) => {
    const prev = before.breaches.find((p) => p.rule_id === b.rule_id && p.subject === b.subject);
    if (!prev) return true;
    // A sell keeps the loss percent of the asset, so only rounding could change it.
    if (b.kind === "stop_loss_pct") return side === "buy" && b.value_pct < prev.value_pct;
    return b.value_pct > prev.value_pct;
  });
}

/** Returns "ok" or the first reason that the trade fails. */
export function checkTrade(input: PlanInput, trade: PlanTrade): string {
  const holding = input.holdings.find((h) => h.instrument_id === trade.instrument_id);
  if (!holding && !input.groups.some((g) => g.buy_instrument_id === trade.instrument_id)) return "unknown_instrument";
  if (holding && holding.value_app === null) return "unknown_value";

  const before = buildPlan({ ...input, extra: null });
  const after = buildPlan({ ...input, extra: { kind: "trade", ...trade } });
  if ("error" in before || "error" in after) return "oversell";

  const worse = worseBreaches(before, after, trade.side);
  if (worse.length > 0) return `new_breach:${worse[0].rule_id}`;

  const memberGroup = input.members[trade.instrument_id];
  const groupId = input.groups.some((g) => g.id === memberGroup)
    ? memberGroup
    : (input.groups.find((g) => g.buy_instrument_id === trade.instrument_id)?.id ?? null);
  if (groupId !== null) {
    const was = before.groups.find((r) => r.group_id === groupId);
    const now = after.groups.find((r) => r.group_id === groupId);
    if (was && now && now.outside_band && was.drift_pct !== null && now.drift_pct !== null) {
      if (abs(now.drift_pct) > abs(was.drift_pct)) return `band:${groupId}`;
    }
  }
  return "ok";
}
