import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Keyboard, ScrollView, StyleSheet, Text, TextInput } from "react-native";

import type { LayoutMode } from "../../hooks/useLayoutMode";
import { colors } from "../theme";
import { Button } from "./Button";
import { FormSheet } from "./FormSheet";

let mockMode: LayoutMode = "tabs";
jest.mock("../../hooks/useLayoutMode", () => ({ useLayoutMode: () => mockMode }));

const theme = colors.light;

function buttonNames() {
  return screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);
}

async function renderForm(onClose = jest.fn(), onSave = jest.fn()) {
  await render(
    <FormSheet
      title="Edit rule"
      onClose={onClose}
      onSave={onSave}
      actions={<Button label="Delete" variant="dangerText" onPress={jest.fn()} />}
      error="Could not save. Try again."
      theme={theme}
    >
      <Text>Fields</Text>
    </FormSheet>,
  );
  return { onClose, onSave };
}

describe("FormSheet", () => {
  beforeEach(() => {
    mockMode = "tabs";
  });
  afterEach(() => jest.restoreAllMocks());

  it("puts Save above Delete on a phone, without Cancel", async () => {
    const { onSave } = await renderForm();
    expect(buttonNames()).toEqual(["Close", "Save", "Delete"]);
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalled();
  });

  it("puts Delete, Cancel and Save in one line on the wide layout", async () => {
    mockMode = "sidebar";
    const { onClose } = await renderForm();
    expect(buttonNames()).toEqual(["Close", "Delete", "Cancel", "Save"]);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the error of the form", async () => {
    await renderForm();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save. Try again.");
  });

  it("keeps Save above the iOS keyboard and hides Delete", async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    jest.spyOn(Keyboard, "addListener").mockImplementation(((name: string, listener: (event: unknown) => void) => {
      listeners[name] = listener;
      return { remove: jest.fn() };
    }) as never);
    await renderForm();
    await act(async () => listeners.keyboardWillShow({ endCoordinates: { height: 336 } }));
    expect(buttonNames()).toEqual(["Close", "Save"]);
    const sheet = screen.getByRole("header", { name: "Edit rule" }).parent!.parent!;
    expect(StyleSheet.flatten(sheet.props.style).paddingBottom).toBe(336);
    await act(async () => listeners.keyboardWillHide({}));
    expect(buttonNames()).toEqual(["Close", "Save", "Delete"]);
  });

  it("scrolls the focused field above the buttons when the keyboard opens", async () => {
    let show: (event: unknown) => void = () => {};
    jest.spyOn(Keyboard, "addListener").mockImplementation(((name: string, listener: (event: unknown) => void) => {
      if (name === "keyboardWillShow") show = listener;
      return { remove: jest.fn() };
    }) as never);
    const field = (y: number) => ({
      measureLayout: (_node: unknown, done: (x: number, y: number, width: number, height: number) => void) => done(0, y, 300, 44),
    });
    const focused = jest.spyOn(TextInput.State, "currentlyFocusedInput").mockReturnValue(field(500) as never);
    const scrollTo = jest.spyOn(ScrollView.prototype as never, "scrollTo" as never).mockImplementation((() => {}) as never);
    await renderForm();
    const scroll = screen.getByTestId("form-scroll");
    const layout = { nativeEvent: { layout: { height: 350 } } };

    await fireEvent(scroll, "layout", layout);
    expect(scrollTo).not.toHaveBeenCalled();

    await act(async () => show({ endCoordinates: { height: 336 } }));
    await fireEvent(scroll, "layout", layout);
    expect(scrollTo).toHaveBeenCalledWith({ y: 206, animated: true });

    scrollTo.mockClear();
    focused.mockReturnValue(field(20) as never);
    await fireEvent(scroll, "layout", layout);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("has only ✕ without onSave", async () => {
    await render(<FormSheet title="Check a trade" onClose={jest.fn()} theme={theme} />);
    expect(buttonNames()).toEqual(["Close"]);
  });
});
