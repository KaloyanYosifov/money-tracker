import { useQuery } from "@powersync/react";

import type { AdvisorRun } from "../generated/schema";
import { newId } from "../domain/ids";
import { toFixed } from "../domain/decimal";
import { checkTrade, withTrade, type PlanInput, type RuleKind, type Side } from "../domain/plan";
import { normalizeDecimal, validateGroup, validateRule } from "../domain/validation";
import type { AcceptResult, InsightCard } from "./insights";
import type { MutationDb, SqlRunner } from "./mutations";

/** The trade of a trade card. amount_app is a decimal string in the app currency. */
export interface TradeAction {
  instrument_id: string;
  side: Side;
  amount_app: string;
}

/** The new target of each group of a target_change card. */
export interface TargetChangeAction {
  targets: { group_id: string; target_pct: string }[];
}

/** The rule of a rule_change card. A null rule_id is a new rule. */
export interface RuleChangeAction {
  rule_id: string | null;
  kind: RuleKind;
  group_id: string | null;
  threshold_pct: string;
  enabled: boolean;
}

export type AdvisorAction = TradeAction | TargetChangeAction | RuleChangeAction;

export type AdvisorRunRow = Pick<AdvisorRun, "id" | "status"> & {
  error: string | null;
  cards_written: number | null;
  finished_at: string | null;
  created_at: string | null;
};

/** The API worker starts a run of a user at most once in this time. */
export const ADVISOR_GAP_MS = 6 * 60 * 60 * 1000;

const ruleKinds: readonly string[] = ["max_position_pct", "max_group_pct", "max_trade_pct", "stop_loss_pct"];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isNullableText(value: unknown): boolean {
  return value === null || isText(value);
}

function isTradeAction(v: Record<string, unknown>): boolean {
  return isText(v.instrument_id) && (v.side === "buy" || v.side === "sell") && isText(v.amount_app);
}

function isTargetChange(v: Record<string, unknown>): boolean {
  return Array.isArray(v.targets) && v.targets.every((t) => isObject(t) && isText(t.group_id) && isText(t.target_pct));
}

function isRuleChange(v: Record<string, unknown>): boolean {
  return (
    isNullableText(v.rule_id) &&
    typeof v.kind === "string" &&
    ruleKinds.includes(v.kind) &&
    isNullableText(v.group_id) &&
    isText(v.threshold_pct) &&
    typeof v.enabled === "boolean"
  );
}

/** Reads the JSON action of an advisor card. Null for a tip, bad JSON, or a shape that does not match the kind. */
export function parseAdvisorAction(card: Pick<InsightCard, "kind" | "action">): AdvisorAction | null {
  if (!card.action) return null;
  let value: unknown;
  try {
    value = JSON.parse(card.action);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const valid =
    (card.kind === "trade" && isTradeAction(value)) ||
    (card.kind === "target_change" && isTargetChange(value)) ||
    (card.kind === "rule_change" && isRuleChange(value));
  return valid ? (value as unknown as AdvisorAction) : null;
}

/** Checks a suggested trade against the local plan now. Returns "ok" or the reason of checkTrade. */
export function recheckTrade(input: PlanInput, action: TradeAction): string {
  const amount = toFixed(action.amount_app);
  if (amount === null || amount <= 0n) return "invalid_amount";
  return checkTrade({ ...input, extra: null }, { instrument_id: action.instrument_id, side: action.side, amount_app: amount });
}

/**
 * The advisor cards to show. A card with a bad action is hidden, and so is a
 * trade card that the local plan does not pass now, or before the plan loads.
 * Each trade card is checked after the trades of the trade cards shown before it.
 */
export function visibleAdvisorCards(cards: InsightCard[], input: PlanInput | null): InsightCard[] {
  let plan = input;
  return cards.filter((card) => {
    if (card.kind === "tip") return true;
    const action = parseAdvisorAction(card);
    if (!action) return false;
    if (card.kind !== "trade") return true;
    const trade = action as TradeAction;
    if (plan === null || recheckTrade(plan, trade) !== "ok") return false;
    plan = withTrade(plan, { instrument_id: trade.instrument_id, side: trade.side, amount_app: toFixed(trade.amount_app) ?? 0n });
    return true;
  });
}

async function setStatus(tx: SqlRunner, id: string, status: "accepted" | "dismissed") {
  await tx.execute("UPDATE insights SET status = ? WHERE id = ?", [status, id]);
}

async function outOfDate(tx: SqlRunner, id: string): Promise<AcceptResult> {
  await setStatus(tx, id, "dismissed");
  return { ok: false, outOfDate: true };
}

/**
 * Writes the targets of a target_change card and accepts the card in one
 * transaction. When a group of the action no longer exists, it dismisses the
 * card and returns an out-of-date result.
 */
export function acceptTargetChange(db: MutationDb, card: InsightCard): Promise<AcceptResult> {
  return db.writeTransaction(async (tx): Promise<AcceptResult> => {
    const action = card.kind === "target_change" ? (parseAdvisorAction(card) as TargetChangeAction | null) : null;
    if (!action) return outOfDate(tx, card.id);
    const rows: { id: string; name: string; band_pct: string; target_pct: string }[] = [];
    for (const target of action.targets) {
      const group = await tx.getOptional<{ id: string; name: string; band_pct: string; target_pct: string }>(
        "SELECT id, name, band_pct, target_pct FROM portfolio_groups WHERE id = ?",
        [target.group_id],
      );
      if (!group) return outOfDate(tx, card.id);
      rows.push(group);
    }
    for (const [i, group] of rows.entries()) {
      const target = normalizeDecimal(action.targets[i].target_pct);
      const errors = validateGroup({ name: group.name, target_pct: target, band_pct: group.band_pct });
      if (errors.length > 0) return { ok: false, errors };
      // Only a changed target is written, so PowerSync uploads a PATCH with only that field.
      if (target !== group.target_pct) {
        await tx.execute("UPDATE portfolio_groups SET target_pct = ? WHERE id = ?", [target, group.id]);
      }
    }
    await setStatus(tx, card.id, "accepted");
    return { ok: true, id: card.id };
  });
}

/**
 * Inserts or updates the rule of a rule_change card and accepts the card in
 * one transaction. When the rule or the group of the action no longer exists,
 * it dismisses the card and returns an out-of-date result.
 */
export function acceptRuleChange(db: MutationDb, card: InsightCard): Promise<AcceptResult> {
  return db.writeTransaction(async (tx): Promise<AcceptResult> => {
    const action = card.kind === "rule_change" ? (parseAdvisorAction(card) as RuleChangeAction | null) : null;
    if (!action) return outOfDate(tx, card.id);
    const existing = action.rule_id
      ? await tx.getOptional<Record<string, string | number | null>>("SELECT * FROM portfolio_rules WHERE id = ?", [action.rule_id])
      : null;
    if (action.rule_id && !existing) return outOfDate(tx, card.id);
    if (action.group_id && !(await tx.getOptional("SELECT id FROM portfolio_groups WHERE id = ?", [action.group_id]))) {
      return outOfDate(tx, card.id);
    }

    const threshold = normalizeDecimal(action.threshold_pct);
    const errors = validateRule({ kind: action.kind, group_id: action.group_id, threshold_pct: threshold, enabled: action.enabled });
    if (errors.length > 0) return { ok: false, errors };
    const values: Record<string, string | number | null> = {
      kind: action.kind,
      group_id: action.group_id,
      threshold_pct: threshold,
      enabled: action.enabled ? 1 : 0,
    };

    let id: string;
    if (existing && action.rule_id) {
      id = action.rule_id;
      const changed = Object.keys(values).filter((column) => values[column] !== existing[column]);
      if (changed.length > 0) {
        await tx.execute(`UPDATE portfolio_rules SET ${changed.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [
          ...changed.map((c) => values[c]),
          id,
        ]);
      }
    } else {
      const settings = await tx.getOptional<{ user_id: string }>("SELECT user_id FROM user_settings LIMIT 1");
      if (!settings) throw new Error("user_settings is not synced yet");
      id = newId();
      await tx.execute(
        "INSERT INTO portfolio_rules (id, user_id, kind, group_id, threshold_pct, enabled) VALUES (?, ?, ?, ?, ?, ?)",
        [id, settings.user_id, values.kind, values.group_id, values.threshold_pct, values.enabled],
      );
    }
    await setStatus(tx, card.id, "accepted");
    return { ok: true, id };
  });
}

/** Marks a trade card done. It writes no trade: the user records the trade after the broker fills it. */
export async function markTradeDone(db: MutationDb, id: string): Promise<void> {
  await db.writeTransaction((tx) => setStatus(tx, id, "accepted"));
}

/**
 * The state of the Run now button. nextAt is set while the 6-hour wait after
 * lastDoneAt, the finished_at of the last done run, lasts.
 */
export function advisorRunState(
  run: Pick<AdvisorRunRow, "status" | "created_at" | "finished_at"> | null,
  lastDoneAt: string | null,
  now: Date,
): { pending: boolean; nextAt: Date | null } {
  if (run?.status === "pending") return { pending: true, nextAt: null };
  if (!lastDoneAt) return { pending: false, nextAt: null };
  const nextAt = new Date(new Date(lastDoneAt).getTime() + ADVISOR_GAP_MS);
  return { pending: false, nextAt: nextAt > now ? nextAt : null };
}

// A run that is not synced yet has no created_at and is the newest.
const newestRunSql = "SELECT * FROM advisor_runs ORDER BY created_at IS NULL DESC, created_at DESC, id LIMIT 1";
const lastDoneSql = "SELECT finished_at FROM advisor_runs WHERE status = 'done' ORDER BY finished_at DESC LIMIT 1";

/** The newest advisor run, or null when there is none. */
export function useAdvisorRun(): AdvisorRunRow | null {
  return useQuery<AdvisorRunRow>(newestRunSql).data[0] ?? null;
}

/** The finished_at of the last done advisor run, or null when there is none. */
export function useLastAdvisorDone(): string | null {
  return useQuery<{ finished_at: string | null }>(lastDoneSql).data[0]?.finished_at ?? null;
}

/**
 * Inserts a pending advisor run. The API worker processes it after the row
 * syncs. It returns an error while a run is pending, and for 6 hours after the
 * last done run.
 */
export function runAdvisor(db: MutationDb, now = new Date()): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  return db.writeTransaction(async (tx) => {
    const last = await tx.getOptional<AdvisorRunRow>(newestRunSql);
    const lastDone = await tx.getOptional<{ finished_at: string | null }>(lastDoneSql);
    const state = advisorRunState(last, lastDone?.finished_at ?? null, now);
    if (state.pending) return { ok: false, error: "The advisor is running." };
    if (state.nextAt) return { ok: false, error: "You can run the advisor once every 6 hours." };

    const settings = await tx.getOptional<{ user_id: string }>("SELECT user_id FROM user_settings LIMIT 1");
    if (!settings) throw new Error("user_settings is not synced yet");
    const id = newId();
    await tx.execute("INSERT INTO advisor_runs (id, user_id, status) VALUES (?, ?, ?)", [id, settings.user_id, "pending"]);
    return { ok: true, id };
  });
}
