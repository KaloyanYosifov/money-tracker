import { asyncDatabase, createTestDatabase, loadFixture, type Fixture, type TestDatabase } from "../../test/sqlite";
import { buildMonthExport, exportFileName } from "./monthExport";

const today = "2026-10-19";

const settings = { id: "s1", user_id: "u1", currency_code: "EUR", month_start_day: 15, hide_future: false };

function account(id: string, name: string, fields: Record<string, unknown> = {}) {
  return { id, user_id: "u1", name, color: "#000000", sort_order: 0, ...fields };
}

function category(id: string, type: string, name: string) {
  return { id, user_id: "u1", type, name, icon: "cart", color: "#000000", sort_order: 0 };
}

let seq = 0;
function tx(type: string, amount_minor: number, date: string, fields: Record<string, unknown> = {}) {
  seq += 1;
  const category_id = type === "income" ? "salary" : "food";
  return { id: `t${seq}`, user_id: "u1", type, amount_minor, currency_code: "EUR", date, name: "", account_id: "bank", category_id, source: "manual", ...fields };
}

function instrument(id: string, symbol: string, kind: string, quote_currency: string) {
  return { id, symbol, name: `${symbol} Test`, exchange: "TEST", kind, quote_currency };
}

function price(instrument_id: string, date: string, close: string) {
  return { id: `${instrument_id}-${date}`, instrument_id, date, close, as_of: `${date}T20:00:00Z` };
}

function trade(instrument_id: string, side: string, date: string, quantity: string) {
  seq += 1;
  return { id: `tr${seq}`, user_id: "u1", instrument_id, side, date, quantity, price: "1", fee: "0" };
}

let sqlite: TestDatabase;

function load(fixture: Fixture) {
  loadFixture(sqlite, fixture);
}

function build(month: string) {
  return buildMonthExport(asyncDatabase(sqlite), month, today);
}

beforeEach(() => {
  sqlite = createTestDatabase();
});

afterEach(() => sqlite.close());

it("names the file after the month", () => {
  expect(exportFileName("2026-09")).toBe("money-tracker-2026-09.json");
});

it("fails without the settings row", async () => {
  await expect(build("2026-09")).rejects.toThrow("user_settings is not synced yet");
});

describe("income, expenses and accounts", () => {
  beforeEach(() =>
    load({
      user_settings: [settings],
      accounts: [
        account("bank", "Bank", { opening_balance_minor: 1000 }),
        account("wallet", "Wallet"),
        account("hidden", "Hidden", { exclude_from_carry_over: true, opening_balance_minor: 999 }),
      ],
      categories: [category("salary", "income", "Salary"), category("food", "expense", "Groceries")],
      transactions: [
        tx("income", 123456, "2026-09-01", { name: "Pay" }),
        tx("expense", 2000, "2026-09-30"),
        tx("expense", 500, "2026-09-10", { account_id: "wallet" }),
        tx("expense", 700, "2026-10-01"),
        tx("income", 100, "2026-10-19", { name: "Refund" }),
        tx("income", 900, "2026-10-20", { name: "Later" }),
      ],
    }),
  );

  it("covers the calendar month and ends on its last day", async () => {
    expect(await build("2026-09")).toEqual({
      version: 1,
      month: "2026-09",
      as_of: "2026-09-30",
      currency: "EUR",
      usd_rate: null,
      income: [{ name: "Pay", amount: "1234.56" }],
      expenses: [{ name: "Groceries", amount: "25.00" }],
      accounts: [
        { name: "Bank", balance: "1224.56" },
        { name: "Wallet", balance: "-5.00" },
      ],
      stocks: [],
      coins: [],
      sold: [],
    });
  });

  it("ends the current month today", async () => {
    const data = await build("2026-10");

    expect(data.as_of).toBe(today);
    expect(data.income).toEqual([{ name: "Refund", amount: "1.00" }]);
    expect(data.accounts[0]).toEqual({ name: "Bank", balance: "1218.56" });
  });
});

describe("portfolio", () => {
  beforeEach(() =>
    load({
      user_settings: [settings],
      instruments: [
        instrument("acme", "ACME", "stock", "USD"),
        instrument("beta", "BETA", "etf", "EUR"),
        instrument("gbp", "POUND", "stock", "GBP"),
        instrument("chf", "FRANC", "stock", "CHF"),
        instrument("none", "NOPRICE", "stock", "USD"),
        instrument("sold", "SOLD", "stock", "USD"),
        instrument("c1", "ZZA-USD", "crypto", "USD"),
        instrument("c2", "ZZB-EUR", "crypto", "EUR"),
        instrument("c3", "ZZC-GBP", "crypto", "GBP"),
        instrument("eurusd", "EURUSD=X", "fx", "USD"),
        instrument("eurgbp", "EURGBP=X", "fx", "GBP"),
      ],
      instrument_prices: [
        price("acme", "2026-09-29", "110.5"),
        price("acme", "2026-10-02", "999"),
        price("beta", "2026-09-29", "20"),
        price("gbp", "2026-09-29", "10"),
        price("chf", "2026-09-29", "10"),
        price("sold", "2026-09-29", "10"),
        price("c1", "2026-09-30", "0.0125"),
        price("c2", "2026-09-30", "4"),
        price("c3", "2026-09-30", "4"),
        price("eurusd", "2026-09-30", "1.25"),
        price("eurgbp", "2026-09-30", "0.8"),
      ],
      trades: [
        ...["acme", "beta", "gbp", "chf", "none", "sold", "c1", "c2", "c3"].map((id) => trade(id, "buy", "2026-09-01", "2.5")),
        trade("sold", "sell", "2026-09-20", "2.5"),
        trade("acme", "sell", "2026-10-02", "1"),
      ],
    }),
  );

  it("gives the quantities, prices and the dollar rate at the end of the month", async () => {
    const data = await build("2026-09");
    const stocks = Object.fromEntries(data.stocks.map((s) => [s.symbol, s]));

    expect(data.usd_rate).toEqual({ value: "0.8", date: "2026-09-30" });
    expect(data.sold).toEqual(["SOLD"]);
    expect(Object.keys(stocks).sort()).toEqual(["ACME", "BETA", "FRANC", "NOPRICE", "POUND"]);
    expect(stocks.ACME).toEqual({
      symbol: "ACME",
      name: "ACME Test",
      quantity: "2.5",
      price: "110.5",
      price_date: "2026-09-29",
      price_currency: "USD",
    });
    expect(stocks.BETA).toMatchObject({ price: "20", price_currency: "EUR" });
    expect(stocks.POUND).toMatchObject({ price: "12.5", price_date: "2026-09-29", price_currency: "EUR" });
    expect(stocks.FRANC).toMatchObject({ quantity: "2.5", price: null, price_date: null, price_currency: "EUR" });
    expect(stocks.NOPRICE).toMatchObject({ quantity: "2.5", price: null, price_date: null, price_currency: "USD" });
  });

  it("dates a converted price by its rate if the rate is older", async () => {
    sqlite.exec("UPDATE instrument_prices SET date = '2026-07-01' WHERE instrument_id IN ('eurgbp', 'eurusd')");
    const data = await build("2026-09");

    expect(data.stocks.find((s) => s.symbol === "POUND")?.price_date).toBe("2026-07-01");
    expect(data.stocks.find((s) => s.symbol === "ACME")?.price_date).toBe("2026-09-29");
    expect(data.coins.find((c) => c.symbol === "ZZB-EUR")?.price_date).toBe("2026-07-01");
  });

  it("gives the coin prices in dollars", async () => {
    const coins = (await build("2026-09")).coins.sort((a, b) => a.symbol.localeCompare(b.symbol));

    expect(coins).toEqual([
      { symbol: "ZZA-USD", name: "ZZA-USD Test", price: "0.0125", price_date: "2026-09-30" },
      { symbol: "ZZB-EUR", name: "ZZB-EUR Test", price: "5", price_date: "2026-09-30" },
      { symbol: "ZZC-GBP", name: "ZZC-GBP Test", price: null, price_date: null },
    ]);
  });
});
