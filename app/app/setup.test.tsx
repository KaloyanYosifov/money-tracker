import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import SetupRoute from "./setup";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

jest.mock("../src/auth/AuthProvider", () => ({
  useAuth: () => ({ getAccessToken: async () => "tok" }),
}));

const mockSetCurrency = jest.fn();
jest.mock("../src/data/setup", () => ({
  ...jest.requireActual("../src/data/setup"),
  createSetupApi: () => ({ setCurrency: mockSetCurrency, needsSetup: jest.fn() }),
}));

const FIELD = "Currency (ISO code, for example EUR)";

beforeEach(() => {
  mockReplace.mockReset();
  mockSetCurrency.mockReset();
});

function continueButton() {
  return screen.getByRole("button", { name: "Continue" });
}

it("keeps only three letters in upper case", async () => {
  await render(<SetupRoute />);

  await fireEvent.changeText(screen.getByLabelText(FIELD), "e1u-rx");

  expect(screen.getByLabelText(FIELD).props.value).toBe("EUR");
});

it("disables Continue until the code has three letters", async () => {
  await render(<SetupRoute />);
  expect(continueButton()).toBeDisabled();

  await fireEvent.changeText(screen.getByLabelText(FIELD), "eu");
  expect(continueButton()).toBeDisabled();

  await fireEvent.changeText(screen.getByLabelText(FIELD), "eur");
  expect(continueButton()).toBeEnabled();
});

it("saves the currency and goes to /spending", async () => {
  mockSetCurrency.mockResolvedValue({ ok: true });
  await render(<SetupRoute />);

  await fireEvent.changeText(screen.getByLabelText(FIELD), "eur");
  await fireEvent.press(continueButton());

  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/spending"));
  expect(mockSetCurrency).toHaveBeenCalledWith("EUR");
});

it("shows an error and stays when the save fails", async () => {
  mockSetCurrency.mockResolvedValue({ ok: false, error: "network" });
  await render(<SetupRoute />);

  await fireEvent.changeText(screen.getByLabelText(FIELD), "eur");
  await fireEvent.press(continueButton());

  expect(await screen.findByText("No connection. Try again.")).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();
});

it("saves from the keyboard Return key only when the code is complete", async () => {
  mockSetCurrency.mockResolvedValue({ ok: true });
  await render(<SetupRoute />);

  await fireEvent.changeText(screen.getByLabelText(FIELD), "eu");
  await fireEvent(screen.getByLabelText(FIELD), "submitEditing");
  expect(mockSetCurrency).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText(FIELD), "eur");
  await fireEvent(screen.getByLabelText(FIELD), "submitEditing");
  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/spending"));
});
