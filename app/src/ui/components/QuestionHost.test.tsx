import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";

import { isQuestionOpen } from "../../data/questions";
import { confirmDialog } from "../../data/session";
import { closeOverlays } from "../overlays";
import { QuestionHost } from "./QuestionHost";

jest.mock("../screens/manage", () => ({
  useScreenSettings: () => ({ settings: undefined, theme: jest.requireActual("../theme").colors.light }),
}));

async function open(message = "You cannot undo this", action = "Delete rule") {
  const answer = jest.fn();
  await act(async () => {
    void confirmDialog(message, action).then(answer);
  });
  return answer;
}

describe("QuestionHost", () => {
  const os = Platform.OS;
  beforeEach(() => {
    Platform.OS = "web";
  });
  afterEach(() => {
    Platform.OS = os;
  });

  it("shows the question and answers yes", async () => {
    await render(<QuestionHost />);
    const answer = await open();
    expect(screen.getByRole("header", { name: "Delete rule?" })).toBeTruthy();
    expect(screen.getByText("You cannot undo this.")).toBeTruthy();
    expect(isQuestionOpen()).toBe(true);

    await fireEvent.press(screen.getByRole("button", { name: "Delete rule" }));
    expect(answer).toHaveBeenCalledWith(true);
    expect(isQuestionOpen()).toBe(false);
    expect(screen.queryByText("You cannot undo this.")).toBeNull();
  });

  it("answers no for Cancel, and when the session ends", async () => {
    await render(<QuestionHost />);
    let answer = await open();
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(answer).toHaveBeenCalledWith(false);

    answer = await open();
    await act(async () => {
      closeOverlays();
    });
    expect(answer).toHaveBeenCalledWith(false);
  });

  it("answers on iOS only after the dialog is gone, so the form below can close", async () => {
    Platform.OS = "ios";
    await render(<QuestionHost />);
    const answer = await open();
    const { onDismiss } = screen.getByTestId("question").props;
    await fireEvent.press(screen.getByRole("button", { name: "Delete rule" }));
    expect(answer).not.toHaveBeenCalled();
    await act(async () => onDismiss());
    expect(answer).toHaveBeenCalledWith(true);
  });

  it("shows the question once, in the host of the form and not in the base host", async () => {
    await render(
      <>
        <QuestionHost />
        <QuestionHost base />
      </>,
    );
    const answer = await open();
    expect(screen.getAllByText("Delete rule?")).toHaveLength(1);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(answer).toHaveBeenCalledWith(false);
  });

  it("answers no when nothing can show the question", async () => {
    expect(await confirmDialog("You cannot undo this", "Delete rule")).toBe(false);
  });
});
