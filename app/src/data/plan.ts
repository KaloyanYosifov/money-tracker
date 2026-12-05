import { useMemo } from "react";
import { useQuery } from "@powersync/react";

import type { PortfolioGroup, PortfolioGroupMember, PortfolioRule } from "../generated/schema";
import { toFixed } from "../domain/decimal";
import { buildPlan, type PlanExtra, type PlanInput } from "../domain/plan";
import { usePortfolio, type Portfolio } from "./portfolio";

export type GroupRow = Pick<PortfolioGroup, "id" | "name" | "target_pct" | "band_pct" | "sort"> & {
  buy_instrument_id: string | null;
};
export type MemberRow = Pick<PortfolioGroupMember, "id" | "instrument_id" | "group_id">;
/** enabled is 0 or 1, as SQLite stores it. */
export type RuleRow = Pick<PortfolioRule, "id" | "kind" | "threshold_pct"> & { group_id: string | null; enabled: number };

const groupsSql = "SELECT id, name, target_pct, band_pct, buy_instrument_id, sort FROM portfolio_groups ORDER BY sort, name";
const membersSql = "SELECT id, instrument_id, group_id FROM portfolio_group_members";
const rulesSql = "SELECT id, kind, group_id, threshold_pct, enabled FROM portfolio_rules ORDER BY kind, id";

function fixed(text: string): bigint {
  return toFixed(text) ?? 0n;
}

/** Maps the portfolio and the plan rows to the input of the plan engine. */
export function planInput(portfolio: Portfolio, groups: GroupRow[], members: MemberRow[], rules: RuleRow[]): PlanInput {
  return {
    holdings: portfolio.holdings.map((h) => ({
      instrument_id: h.instrumentId,
      symbol: h.symbol,
      kind: h.kind,
      quantity: h.quantity,
      close: h.close,
      rate: h.rate,
      value_app: h.app.value,
      cost_app: h.app.cost,
    })),
    groups: groups.map((g) => ({
      id: g.id,
      name: g.name,
      target_pct: fixed(g.target_pct),
      band_pct: fixed(g.band_pct),
      buy_instrument_id: g.buy_instrument_id ?? null,
      sort: g.sort,
    })),
    members: Object.fromEntries(members.map((m) => [m.instrument_id, m.group_id])),
    rules: rules.map((r) => ({
      id: r.id,
      kind: r.kind,
      group_id: r.group_id ?? null,
      threshold_pct: fixed(r.threshold_pct),
      enabled: Boolean(r.enabled),
    })),
  };
}

function extraKey(extra: PlanExtra | null | undefined): string {
  if (!extra) return "";
  if (extra.kind === "cash") return `cash:${extra.amount_app}`;
  return `trade:${extra.instrument_id}:${extra.side}:${extra.amount_app}`;
}

/** The plan of the user, with an optional cash amount or trade. plan is null until the portfolio loads. */
export function usePlan(extra?: PlanExtra | null) {
  const portfolio = usePortfolio();
  const groups = useQuery<GroupRow>(groupsSql);
  const members = useQuery<MemberRow>(membersSql);
  const rules = useQuery<RuleRow>(rulesSql);

  const input = useMemo(
    () => (portfolio.data === null ? null : planInput(portfolio.data, groups.data, members.data, rules.data)),
    [portfolio.data, groups.data, members.data, rules.data],
  );
  const key = extraKey(extra);
  const plan = useMemo(
    () => (input === null ? null : buildPlan({ ...input, extra: extra ?? null })),
    // extra is compared by its key, so a new object with the same values does not rebuild the plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [input, key],
  );
  return {
    plan,
    input,
    portfolio: portfolio.data,
    groups: groups.data,
    members: members.data,
    rules: rules.data,
    isLoading: portfolio.isLoading || groups.isLoading || members.isLoading || rules.isLoading,
  };
}
