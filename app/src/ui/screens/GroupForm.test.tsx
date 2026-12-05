import { fireEvent, render, screen } from "@testing-library/react-native";

import type { GroupRow, MemberRow } from "../../data/plan";
import { GroupForm } from "./GroupForm";

const mockGroups: GroupRow[] = [
  { id: "g1", name: "Core", target_pct: "60", band_pct: "5", buy_instrument_id: "aaa", sort: 0 },
  { id: "g2", name: "Growth", target_pct: "40", band_pct: "5", buy_instrument_id: null, sort: 1 },
];
const mockMembers: MemberRow[] = [
  { id: "m1", instrument_id: "aaa", group_id: "g1" },
  { id: "m2", instrument_id: "bbb", group_id: "g2" },
];
const mockInstruments = [
  { id: "aaa", symbol: "AAA", kind: "stock" },
  { id: "bbb", symbol: "BBB", kind: "etf" },
  { id: "ccc", symbol: "CCC", kind: "crypto" },
];

jest.mock("@powersync/react", () => ({
  useQuery: (sql: string) => {
    if (sql.includes("FROM portfolio_groups")) return { data: mockGroups, isLoading: false };
    if (sql.includes("FROM portfolio_group_members")) return { data: mockMembers, isLoading: false };
    if (sql.includes("FROM instruments")) return { data: mockInstruments, isLoading: false };
    return { data: [{ id: "s1", currency_code: "EUR", theme: "light" }], isLoading: false };
  },
  usePowerSync: () => ({}),
}));

const mockSaveGroup = jest.fn();
const mockSetGroupMembers = jest.fn();
const mockDeleteGroup = jest.fn();
jest.mock("../../data/mutations", () => ({
  saveGroup: (...args: unknown[]) => mockSaveGroup(...args),
  setGroupMembers: (...args: unknown[]) => mockSetGroupMembers(...args),
  deleteGroup: (...args: unknown[]) => mockDeleteGroup(...args),
}));

const mockConfirm = jest.fn();
jest.mock("../../data/session", () => ({
  confirmDialog: (...args: unknown[]) => mockConfirm(...args),
}));

jest.mock("../../hooks/useShortcuts", () => ({ useShortcuts: () => {} }));

beforeEach(() => {
  mockSaveGroup.mockReset().mockResolvedValue({ ok: true, id: "new-id" });
  mockSetGroupMembers.mockReset().mockResolvedValue(undefined);
  mockDeleteGroup.mockReset().mockResolvedValue({ ok: true, id: "g1" });
  mockConfirm.mockReset().mockResolvedValue(true);
});

function saveButton() {
  return screen.getByRole("button", { name: "Save" });
}

describe("GroupForm", () => {
  it("saves the name, target, band, buy asset and members of a new group", async () => {
    const onClose = jest.fn();
    await render(<GroupForm id={null} platform="ios" onClose={onClose} />);

    await fireEvent.changeText(screen.getByLabelText("Name"), "Value");
    await fireEvent.changeText(screen.getByLabelText("Target %"), "20");
    await fireEvent.changeText(screen.getByLabelText("Band %"), "2,5");
    await fireEvent.press(screen.getByTestId("group-buy"));
    await fireEvent.press(screen.getByTestId("group-buy-option-CCC"));
    await fireEvent.press(screen.getByTestId("group-member-ccc"));
    await fireEvent.press(saveButton());

    expect(mockSaveGroup).toHaveBeenCalledWith(expect.anything(), {
      name: "Value",
      target_pct: "20",
      band_pct: "2.5",
      buy_instrument_id: "ccc",
    });
    expect(mockSetGroupMembers).toHaveBeenCalledWith(expect.anything(), "new-id", ["ccc"]);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the field errors and saves nothing", async () => {
    await render(<GroupForm id={null} platform="ios" onClose={jest.fn()} />);

    await fireEvent.changeText(screen.getByLabelText("Target %"), "101");
    await fireEvent.changeText(screen.getByLabelText("Band %"), "5.555");
    await fireEvent.press(saveButton());

    expect(screen.getByText("Enter a name")).toBeOnTheScreen();
    expect(screen.getAllByText("Enter a percent from 0 to 100, for example 12.5")).toHaveLength(2);
    expect(mockSaveGroup).not.toHaveBeenCalled();
  });

  it("shows the group of an asset in another group, and a check moves it", async () => {
    mockSaveGroup.mockResolvedValue({ ok: true, id: "g1" });
    await render(<GroupForm id="g1" platform="ios" onClose={jest.fn()} />);

    expect(screen.getByLabelText("Name").props.value).toBe("Core");
    expect(screen.getByTestId("group-member-aaa").props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId("group-member-bbb").props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByText("In Growth")).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId("group-member-bbb"));
    await fireEvent.press(saveButton());

    expect(mockSaveGroup).toHaveBeenCalledWith(expect.anything(), {
      id: "g1",
      name: "Core",
      target_pct: "60",
      band_pct: "5",
      buy_instrument_id: "aaa",
    });
    expect(mockSetGroupMembers).toHaveBeenCalledWith(expect.anything(), "g1", ["aaa", "bbb"]);
  });

  it("deletes the group after a confirmation", async () => {
    const onClose = jest.fn();
    await render(<GroupForm id="g1" platform="ios" onClose={onClose} />);

    await fireEvent.press(screen.getByTestId("group-delete"));

    expect(mockConfirm).toHaveBeenCalledWith("Delete this group and its rules", "Delete");
    expect(mockDeleteGroup).toHaveBeenCalledWith(expect.anything(), "g1");
    expect(onClose).toHaveBeenCalled();
  });

  it("does not delete when the user cancels", async () => {
    mockConfirm.mockResolvedValue(false);
    await render(<GroupForm id="g1" platform="ios" onClose={jest.fn()} />);

    await fireEvent.press(screen.getByTestId("group-delete"));

    expect(mockDeleteGroup).not.toHaveBeenCalled();
  });
});
