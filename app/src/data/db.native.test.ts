import { open } from "@op-engineering/op-sqlite";
import * as SecureStore from "expo-secure-store";

import { createDatabase } from "./db.native";

jest.mock("@op-engineering/op-sqlite", () => ({ open: jest.fn() }));
jest.mock("@powersync/react-native", () => ({ PowerSyncDatabase: jest.fn() }));
jest.mock("expo-crypto", () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(0xab)) }));
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));

const openMock = open as jest.Mock;
const getItem = SecureStore.getItemAsync as jest.Mock;
const setItem = SecureStore.setItemAsync as jest.Mock;
const remove = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  openMock.mockReturnValue({ delete: remove });
});

describe("createDatabase", () => {
  it("removes the old database files before it keeps a new key", async () => {
    getItem.mockResolvedValue(null);
    const order: string[] = [];
    remove.mockImplementation(() => order.push("delete"));
    setItem.mockImplementation(async () => {
      order.push("keep key");
    });

    await createDatabase();

    expect(openMock.mock.calls.map(([options]) => options.name)).toEqual(["money.db", "money.db-wal", "money.db-shm"]);
    expect(order).toEqual(["delete", "delete", "delete", "keep key"]);
  });

  it("keeps the database files when the key exists", async () => {
    getItem.mockResolvedValue("ab".repeat(32));

    await createDatabase();

    expect(openMock).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });
});
