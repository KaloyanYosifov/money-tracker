import { validateGroup, validateRule, validateSwap, type GroupInput, type RuleInput, type SwapInput } from "./validation";

const valid: SwapInput = {
  from_instrument_id: "i1",
  to_instrument_id: "i2",
  date: "2026-05-04",
  from_quantity: "1",
  to_quantity: "2498",
  fee: "2",
  value: "2500",
  to_value: "2500",
  note: "Test swap",
};

describe("validateSwap", () => {
  it("accepts a valid swap", () => {
    expect(validateSwap(valid)).toEqual([]);
  });

  it.each([
    ["missing from_instrument_id", { from_instrument_id: "" }, "from_instrument_id", "required"],
    ["missing to_instrument_id", { to_instrument_id: "" }, "to_instrument_id", "required"],
    ["the same instrument on both sides", { to_instrument_id: "i1" }, "to_instrument_id", "same_instrument"],
    ["a bad date", { date: "2026-02-30" }, "date", "invalid"],
    ["a zero from_quantity", { from_quantity: "0" }, "from_quantity", "invalid"],
    ["a to_quantity that is not a number", { to_quantity: "abc" }, "to_quantity", "invalid"],
    ["a zero value", { value: "0" }, "value", "invalid"],
    ["an empty to_value", { to_value: "" }, "to_value", "invalid"],
    ["a negative fee", { fee: "-1" }, "fee", "invalid"],
    ["a note of 201 characters", { note: "a".repeat(201) }, "note", "too_long"],
  ] as const)("rejects %s", (_name, change, field, code) => {
    expect(validateSwap({ ...valid, ...change })).toEqual([{ field, code }]);
  });
});

describe("validateGroup", () => {
  const group: GroupInput = { name: "Core", target_pct: "70", band_pct: "5", buy_instrument_id: null };

  it("accepts a valid group", () => {
    expect(validateGroup(group)).toEqual([]);
    expect(validateGroup({ ...group, target_pct: "100", band_pct: "2.5" })).toEqual([]);
  });

  it.each([
    ["an empty name", { name: "" }, "name", "required"],
    ["a name of 61 characters", { name: "a".repeat(61) }, "name", "too_long"],
    ["a target above 100", { target_pct: "100.01" }, "target_pct", "out_of_range"],
    ["a target with 3 decimals", { target_pct: "7.555" }, "target_pct", "invalid"],
    ["a band that is not a number", { band_pct: "abc" }, "band_pct", "invalid"],
  ] as const)("rejects %s", (_name, change, field, code) => {
    expect(validateGroup({ ...group, ...change })).toEqual([{ field, code }]);
  });
});

describe("validateRule", () => {
  const rule: RuleInput = { kind: "max_position_pct", group_id: null, threshold_pct: "10", enabled: true };

  it("accepts a valid rule", () => {
    expect(validateRule(rule)).toEqual([]);
    expect(validateRule({ ...rule, kind: "max_group_pct", group_id: "g1" })).toEqual([]);
  });

  it.each([
    ["max_group_pct without a group", { kind: "max_group_pct" }, "group_id", "required"],
    ["a threshold of 0", { threshold_pct: "0" }, "threshold_pct", "out_of_range"],
    ["a threshold of 0.00", { threshold_pct: "0.00" }, "threshold_pct", "out_of_range"],
    ["a threshold above 100", { threshold_pct: "101" }, "threshold_pct", "out_of_range"],
    ["an unknown kind", { kind: "max_loss" }, "kind", "invalid"],
  ] as const)("rejects %s", (_name, change, field, code) => {
    expect(validateRule({ ...rule, ...change } as RuleInput)).toEqual([{ field, code }]);
  });
});
