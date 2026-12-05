import { asyncDatabase, createTestDatabase, loadFixture, type AsyncTestDatabase, type TestDatabase } from "../../test/sqlite";
import { SCALE, toFixed } from "../domain/decimal";
import type { PlanInput } from "../domain/plan";
import {
  acceptRuleChange,
  acceptTargetChange,
  advisorRunState,
  markTradeDone,
  parseAdvisorAction,
  recheckTrade,
  runAdvisor,
  useAdvisorRun,
  visibleAdvisorCards,
} from "./advisor";
import type { InsightCard } from "./insights";

let mockDb: TestDatabase;

jest.mock("@powersync/react", () => ({
  useQuery: (sql: string, parameters: unknown[] = []) => ({ data: mockDb.prepare(sql).all(parameters), isLoading: false }),
}));

function fixed(text: string): bigint {
  const value = toFixed(text);
  if (value === null) throw new Error(`bad decimal ${text}`);
  return value;
}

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
  theme: "system",
  summary_font: "mono",
  icon_style: "filled",
  insights_enabled: true,
};

const groups = [
  { id: "g1", user_id: "u1", name: "Core", target_pct: "60", band_pct: "5", sort: 0 },
  { id: "g2", user_id: "u1", name: "Growth", target_pct: "40", band_pct: "5", sort: 1 },
];
const rules = [{ id: "r1", user_id: "u1", kind: "max_position_pct", group_id: null, threshold_pct: "65", enabled: 1 }];

function advisorCard(id: string, kind: InsightCard["kind"], action: unknown): InsightCard {
  return {
    id,
    user_id: "u1",
    kind,
    title: "A suggestion",
    body: "Some text",
    fingerprint: `fp-${id}`,
    status: "open",
    source: "advisor",
    action: action === null ? null : JSON.stringify(action),
    created_at: "2026-12-01T06:00:00Z",
    updated_at: "2026-12-01T06:00:00Z",
  };
}

const planInput: PlanInput = {
  holdings: [
    {
      instrument_id: "aaa",
      symbol: "AAA",
      kind: "stock",
      quantity: fixed("6"),
      close: fixed("100"),
      rate: SCALE,
      value_app: fixed("600"),
      cost_app: fixed("500"),
    },
    {
      instrument_id: "bbb",
      symbol: "BBB",
      kind: "stock",
      quantity: fixed("4"),
      close: fixed("100"),
      rate: SCALE,
      value_app: fixed("400"),
      cost_app: fixed("400"),
    },
  ],
  groups: [
    { id: "g1", name: "Core", target_pct: fixed("60"), band_pct: fixed("5"), buy_instrument_id: null, sort: 0 },
    { id: "g2", name: "Growth", target_pct: fixed("40"), band_pct: fixed("5"), buy_instrument_id: null, sort: 1 },
  ],
  members: { aaa: "g1", bbb: "g2" },
  rules: [{ id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: fixed("65"), enabled: true }],
};

let sqlite: TestDatabase;
let db: AsyncTestDatabase;

beforeEach(() => {
  sqlite = createTestDatabase();
  loadFixture(sqlite, { user_settings: [userSettings], portfolio_groups: groups, portfolio_rules: rules });
  db = asyncDatabase(sqlite);
  mockDb = sqlite;
});

afterEach(() => jest.restoreAllMocks());

function load(cards: InsightCard[]) {
  loadFixture(sqlite, { insights: cards as unknown as Record<string, unknown>[] });
}

function row(table: string, id: string) {
  return sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
}

describe("parseAdvisorAction", () => {
  it("decodes the three action shapes", () => {
    const trade = { instrument_id: "aaa", side: "buy", amount_app: "100.00" };
    const target = { targets: [{ group_id: "g1", target_pct: "50" }] };
    const rule = { rule_id: null, kind: "max_group_pct", group_id: "g1", threshold_pct: "70", enabled: true };
    expect(parseAdvisorAction(advisorCard("t", "trade", trade))).toEqual(trade);
    expect(parseAdvisorAction(advisorCard("g", "target_change", target))).toEqual(target);
    expect(parseAdvisorAction(advisorCard("r", "rule_change", rule))).toEqual(rule);
  });

  it.each([
    ["trade", { instrument_id: "aaa", side: "hold", amount_app: "100" }],
    ["trade", { instrument_id: "aaa", side: "buy", amount_app: 100 }],
    ["target_change", { targets: [{ group_id: "g1" }] }],
    ["target_change", { targets: "all" }],
    ["rule_change", { rule_id: null, kind: "max_loss", group_id: null, threshold_pct: "5", enabled: true }],
    ["rule_change", { rule_id: null, kind: "stop_loss_pct", group_id: null, threshold_pct: "5" }],
    ["tip", null],
  ] as const)("returns null for a bad %s shape", (kind, action) => {
    expect(parseAdvisorAction(advisorCard("x", kind, action))).toBeNull();
  });

  it("returns null for bad JSON", () => {
    expect(parseAdvisorAction({ kind: "trade", action: "{" })).toBeNull();
  });
});

describe("recheckTrade", () => {
  it("passes a trade inside the plan", () => {
    expect(recheckTrade(planInput, { instrument_id: "aaa", side: "buy", amount_app: "100" })).toBe("ok");
  });

  it("fails a trade that breaks a rule, an oversell and an unknown asset", () => {
    expect(recheckTrade(planInput, { instrument_id: "aaa", side: "buy", amount_app: "500" })).toBe("new_breach:r1");
    expect(recheckTrade(planInput, { instrument_id: "bbb", side: "sell", amount_app: "500" })).toBe("oversell");
    expect(recheckTrade(planInput, { instrument_id: "zzz", side: "buy", amount_app: "10" })).toBe("unknown_instrument");
  });

  it("hides a trade card that fails, and shows the other cards", () => {
    const cards = [
      advisorCard("ok", "trade", { instrument_id: "aaa", side: "buy", amount_app: "100" }),
      advisorCard("bad", "trade", { instrument_id: "aaa", side: "buy", amount_app: "500" }),
      advisorCard("tip", "tip", null),
      advisorCard("target", "target_change", { targets: [{ group_id: "g1", target_pct: "50" }, { group_id: "g2", target_pct: "50" }] }),
    ];
    expect(visibleAdvisorCards(cards, planInput).map((c) => c.id)).toEqual(["ok", "tip", "target"]);
    expect(visibleAdvisorCards(cards, null).map((c) => c.id)).toEqual(["tip", "target"]);
  });

  it("checks each trade card after the trades of the cards before it", () => {
    // Each buy alone keeps AAA under 65%; after both, AAA is 760 of 1160.
    const cards = [
      advisorCard("first", "trade", { instrument_id: "aaa", side: "buy", amount_app: "80" }),
      advisorCard("second", "trade", { instrument_id: "aaa", side: "buy", amount_app: "80" }),
    ];
    expect(recheckTrade(planInput, { instrument_id: "aaa", side: "buy", amount_app: "80" })).toBe("ok");
    expect(visibleAdvisorCards(cards, planInput).map((c) => c.id)).toEqual(["first"]);
  });
});

describe("acceptTargetChange", () => {
  it("writes all group targets and accepts the card in one transaction", async () => {
    load([advisorCard("c1", "target_change", { targets: [{ group_id: "g1", target_pct: "50" }, { group_id: "g2", target_pct: "50" }] })]);
    const spy = jest.spyOn(db, "writeTransaction");

    const result = await acceptTargetChange(db, row("insights", "c1") as unknown as InsightCard);

    expect(result.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(row("portfolio_groups", "g1")?.target_pct).toBe("50");
    expect(row("portfolio_groups", "g2")?.target_pct).toBe("50");
    expect(row("insights", "c1")?.status).toBe("accepted");
  });

  it("dismisses the card when a group no longer exists", async () => {
    load([advisorCard("c1", "target_change", { targets: [{ group_id: "g1", target_pct: "50" }, { group_id: "gone", target_pct: "50" }] })]);

    const result = await acceptTargetChange(db, row("insights", "c1") as unknown as InsightCard);

    expect(result).toEqual({ ok: false, outOfDate: true });
    expect(row("insights", "c1")?.status).toBe("dismissed");
    expect(row("portfolio_groups", "g1")?.target_pct).toBe("60");
  });
});

describe("acceptRuleChange", () => {
  it("updates an existing rule", async () => {
    load([advisorCard("c1", "rule_change", { rule_id: "r1", kind: "max_position_pct", group_id: null, threshold_pct: "70", enabled: true })]);

    const result = await acceptRuleChange(db, row("insights", "c1") as unknown as InsightCard);

    expect(result).toEqual({ ok: true, id: "r1" });
    expect(row("portfolio_rules", "r1")).toEqual(expect.objectContaining({ threshold_pct: "70", enabled: 1 }));
    expect(row("insights", "c1")?.status).toBe("accepted");
  });

  it("inserts a new rule", async () => {
    load([advisorCard("c1", "rule_change", { rule_id: null, kind: "max_group_pct", group_id: "g2", threshold_pct: "45", enabled: true })]);

    const result = await acceptRuleChange(db, row("insights", "c1") as unknown as InsightCard);

    expect(result.ok).toBe(true);
    const added = sqlite.prepare("SELECT user_id, kind, group_id, threshold_pct, enabled FROM portfolio_rules WHERE id <> 'r1'").all();
    expect(added).toEqual([{ user_id: "u1", kind: "max_group_pct", group_id: "g2", threshold_pct: "45", enabled: 1 }]);
    expect(row("insights", "c1")?.status).toBe("accepted");
  });

  it.each([
    ["rule", { rule_id: "gone", kind: "max_position_pct", group_id: null, threshold_pct: "70", enabled: true }],
    ["group", { rule_id: null, kind: "max_group_pct", group_id: "gone", threshold_pct: "45", enabled: true }],
  ])("dismisses the card when the %s no longer exists", async (_, action) => {
    load([advisorCard("c1", "rule_change", action)]);

    const result = await acceptRuleChange(db, row("insights", "c1") as unknown as InsightCard);

    expect(result).toEqual({ ok: false, outOfDate: true });
    expect(row("insights", "c1")?.status).toBe("dismissed");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM portfolio_rules").get()).toEqual({ n: 1 });
  });
});

describe("markTradeDone", () => {
  it("accepts the card and writes no trade", async () => {
    load([advisorCard("c1", "trade", { instrument_id: "aaa", side: "buy", amount_app: "100" })]);

    await markTradeDone(db, "c1");

    expect(row("insights", "c1")?.status).toBe("accepted");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM trades").get()).toEqual({ n: 0 });
  });
});

describe("runAdvisor", () => {
  const now = new Date("2026-12-07T12:00:00Z");

  it("inserts a pending run", async () => {
    const result = await runAdvisor(db, now);

    expect(result.ok).toBe(true);
    expect(sqlite.prepare("SELECT user_id, status FROM advisor_runs").all()).toEqual([{ user_id: "u1", status: "pending" }]);
  });

  it("returns an error when a run is pending", async () => {
    loadFixture(sqlite, { advisor_runs: [{ id: "a1", user_id: "u1", status: "pending", created_at: "2026-12-07T11:00:00Z" }] });

    expect(await runAdvisor(db, now)).toEqual({ ok: false, error: "The advisor is running." });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM advisor_runs").get()).toEqual({ n: 1 });
  });

  it("returns an error less than 6 hours after the last run", async () => {
    loadFixture(sqlite, {
      advisor_runs: [{ id: "a1", user_id: "u1", status: "done", created_at: "2026-12-07T06:00:00Z", finished_at: "2026-12-07T06:30:00Z" }],
    });

    expect(await runAdvisor(db, now)).toEqual({ ok: false, error: "You can run the advisor once every 6 hours." });
    expect(await runAdvisor(db, new Date("2026-12-07T12:30:00Z"))).toEqual(expect.objectContaining({ ok: true }));
  });

  it("inserts a run less than 6 hours after a failed run", async () => {
    loadFixture(sqlite, {
      advisor_runs: [{ id: "a1", user_id: "u1", status: "failed", created_at: "2026-12-07T10:00:00Z", finished_at: "2026-12-07T10:01:00Z" }],
    });

    expect(await runAdvisor(db, now)).toEqual(expect.objectContaining({ ok: true }));
  });
});

describe("useAdvisorRun", () => {
  it("returns null with no runs and the newest run otherwise", () => {
    expect(useAdvisorRun()).toBeNull();
    loadFixture(sqlite, {
      advisor_runs: [
        { id: "old", user_id: "u1", status: "failed", created_at: "2026-11-30T06:00:00Z", finished_at: "2026-11-30T06:01:00Z" },
        { id: "new", user_id: "u1", status: "done", created_at: "2026-12-07T06:00:00Z", finished_at: "2026-12-07T06:05:00Z" },
      ],
    });
    expect(useAdvisorRun()?.id).toBe("new");
  });
});

describe("advisorRunState", () => {
  const now = new Date("2026-12-07T12:00:00Z");

  it("can run with no runs or 6 hours after the last done run", () => {
    expect(advisorRunState(null, null, now)).toEqual({ pending: false, nextAt: null });
    expect(advisorRunState({ status: "done", created_at: "2026-12-07T05:00:00Z", finished_at: "2026-12-07T06:00:00Z" }, "2026-12-07T06:00:00Z", now)).toEqual({
      pending: false,
      nextAt: null,
    });
  });

  it("can run after a failed run", () => {
    expect(advisorRunState({ status: "failed", created_at: "2026-12-07T08:00:00Z", finished_at: "2026-12-07T09:00:00Z" }, null, now)).toEqual({
      pending: false,
      nextAt: null,
    });
  });

  it("cannot run while a run is pending or within 6 hours of a done run", () => {
    expect(advisorRunState({ status: "pending", created_at: null, finished_at: null }, null, now)).toEqual({ pending: true, nextAt: null });
    expect(advisorRunState({ status: "failed", created_at: "2026-12-07T10:00:00Z", finished_at: "2026-12-07T10:01:00Z" }, "2026-12-07T09:00:00Z", now)).toEqual({
      pending: false,
      nextAt: new Date("2026-12-07T15:00:00Z"),
    });
  });
});
