import { fireEvent, render, screen } from "@testing-library/react-native";

import type { GroupRow, RuleRow } from "../../data/plan";
import { RuleForm } from "./RuleForm";

const mockGroups: GroupRow[] = [
  { id: "g1", name: "Core", target_pct: "60", band_pct: "5", buy_instrument_id: null, sort: 0 },
  { id: "g2", name: "Growth", target_pct: "40", band_pct: "5", buy_instrument_id: null, sort: 1 },
];
const mockRules: RuleRow[] = [{ id: "r1", kind: "max_group_pct", group_id: "g2", threshold_pct: "45", enabled: 1 }];

jest.mock("@powersync/react", () => ({
  useQuery: (sql: string) => {
    if (sql.includes("FROM portfolio_groups")) return { data: mockGroups, isLoading: false };
    if (sql.includes("FROM portfolio_rules")) return { data: mockRules, isLoading: false };
    return { data: [{ id: "s1", currency_code: "EUR", theme: "light" }], isLoading: false };
  },
  usePowerSync: () => ({}),
}));

const mockSaveRule = jest.fn();
const mockDeleteRule = jest.fn();
jest.mock("../../data/mutations", () => ({
  saveRule: (...args: unknown[]) => mockSaveRule(...args),
  deleteRule: (...args: unknown[]) => mockDeleteRule(...args),
}));

const mockConfirm = jest.fn();
jest.mock("../../data/session", () => ({
  confirmDialog: (...args: unknown[]) => mockConfirm(...args),
}));

jest.mock("../../hooks/useShortcuts", () => ({ useShortcuts: () => {} }));

beforeEach(() => {
  mockSaveRule.mockReset().mockResolvedValue({ ok: true, id: "new-id" });
  mockDeleteRule.mockReset().mockResolvedValue({ ok: true, id: "r1" });
  mockConfirm.mockReset().mockResolvedValue(true);
});

function options() {
  return screen.getAllByRole("radio").map((o) => o.props.accessibilityLabel);
}

describe("RuleForm", () => {
  it("shows the four kinds with one plain-language label each", async () => {
    await render(<RuleForm id={null} platform="ios" onClose={jest.fn()} />);

    await fireEvent.press(screen.getByTestId("rule-kind"));

    expect(options()).toEqual([
      "Max share of one position",
      "Max share of one group",
      "Max size of one trade",
      "Stop loss on a position",
    ]);
  });

  it("shows Whole portfolio first in the group picker", async () => {
    await render(<RuleForm id={null} platform="ios" onClose={jest.fn()} />);

    await fireEvent.press(screen.getByTestId("rule-group"));

    expect(options()).toEqual(["Whole portfolio", "Core", "Growth"]);
  });

  it("leaves out Whole portfolio for a group limit", async () => {
    await render(<RuleForm id={null} platform="ios" onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("rule-kind"));
    await fireEvent.press(screen.getByTestId("rule-kind-option-Max share of one group"));

    await fireEvent.press(screen.getByTestId("rule-group"));

    expect(options()).toEqual(["Core", "Growth"]);
  });

  it("saves a new rule for the whole portfolio", async () => {
    const onClose = jest.fn();
    await render(<RuleForm id={null} platform="ios" onClose={onClose} />);

    await fireEvent.changeText(screen.getByLabelText("Limit %"), "10");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));

    expect(mockSaveRule).toHaveBeenCalledWith(expect.anything(), {
      kind: "max_position_pct",
      group_id: null,
      threshold_pct: "10",
      enabled: true,
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("asks for a group for a group limit and a limit above 0", async () => {
    await render(<RuleForm id={null} platform="ios" onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId("rule-kind"));
    await fireEvent.press(screen.getByTestId("rule-kind-option-Max share of one group"));

    await fireEvent.changeText(screen.getByLabelText("Limit %"), "0");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText("Pick a group")).toBeOnTheScreen();
    expect(screen.getByText("Enter a percent above 0 and up to 100")).toBeOnTheScreen();
    expect(mockSaveRule).not.toHaveBeenCalled();
  });

  it("edits a rule and deletes it after a confirmation", async () => {
    const onClose = jest.fn();
    await render(<RuleForm id="r1" platform="ios" onClose={onClose} />);

    expect(screen.getByTestId("rule-group").props.accessibilityLabel).toBe("Group, Growth");
    await fireEvent.changeText(screen.getByLabelText("Limit %"), "50");
    await fireEvent(screen.getByLabelText("On"), "valueChange", false);
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(mockSaveRule).toHaveBeenCalledWith(expect.anything(), {
      id: "r1",
      kind: "max_group_pct",
      group_id: "g2",
      threshold_pct: "50",
      enabled: false,
    });

    await fireEvent.press(screen.getByTestId("rule-delete"));
    expect(mockConfirm).toHaveBeenCalledWith("Delete this rule", "Delete");
    expect(mockDeleteRule).toHaveBeenCalledWith(expect.anything(), "r1");
  });
});
