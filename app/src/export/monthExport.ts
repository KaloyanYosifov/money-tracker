import type { SqlRunner } from "../data/mutations";
import { loadPortfolioAt, type PortfolioHolding } from "../data/portfolio";
import { carryOver, categoryTotals, incomeByName, nextDay, type CarryOver, type CategoryTotal, type IncomeTotal, type SqlQuery } from "../data/queries";
import { div, fromFixed } from "../domain/decimal";
import { amountInputText } from "../domain/money";
import { calendarMonth } from "../domain/period";
import { toApp } from "../domain/portfolio";

interface AssetPrice {
  symbol: string;
  name: string;
  price: string | null;
  price_date: string | null;
}

/** The file that libreoffice/money_tracker_import.py reads. Amounts, quantities, prices and rates are decimal strings. */
export interface MonthExport {
  version: 1;
  month: string;
  as_of: string;
  currency: string;
  /** App currency units for one dollar. */
  usd_rate: { value: string; date: string } | null;
  income: { name: string; amount: string }[];
  expenses: { name: string; amount: string }[];
  accounts: { name: string; balance: string }[];
  stocks: (AssetPrice & { quantity: string; price_currency: string })[];
  /** Prices in dollars. */
  coins: AssetPrice[];
  sold: string[];
}

export function exportFileName(month: string): string {
  return `money-tracker-${month}.json`;
}

/** Without rateDate the price needs no conversion. A converted price is as old as the older of its close and its rate. */
function asset(h: PortfolioHolding, price: bigint | null, rateDate?: string): AssetPrice {
  const closeDate = h.closeDate !== null && rateDate !== undefined && rateDate < h.closeDate ? rateDate : h.closeDate;
  return {
    symbol: h.symbol,
    name: h.name,
    price: price === null ? null : fromFixed(price),
    price_date: price === null ? null : closeDate,
  };
}

/** The data of one `YYYY-MM` calendar month, up to its last day or today. */
export async function buildMonthExport(db: SqlRunner, month: string, today: string): Promise<MonthExport> {
  const settings = await db.getOptional<{ currency_code: string }>("SELECT currency_code FROM user_settings LIMIT 1");
  if (!settings) throw new Error("user_settings is not synced yet");
  const currency = settings.currency_code;
  const { start, end } = calendarMonth(month);
  const asOf = end < today ? end : today;
  const range = { start, end: asOf };
  const amount = (minor: number) => amountInputText(minor, currency, "en");
  const all = <T>(query: SqlQuery) => db.getAll<T>(query.sql, query.parameters);

  const income = await all<IncomeTotal>(incomeByName(range, today));
  const expenses = await all<CategoryTotal>(categoryTotals(range, null, "expense", today));
  const balances = await all<CarryOver>(carryOver(nextDay(asOf), null, today));
  // carryOver gives 0 for these accounts, which is not their balance.
  const excluded = await db.getAll<{ id: string }>("SELECT id FROM accounts WHERE exclude_from_carry_over = 1");
  const excludedIds = new Set(excluded.map((a) => a.id));
  const { holdings, soldSymbols, usdRate, rateDates } = await loadPortfolioAt(db, currency, asOf);

  const stock = (h: PortfolioHolding) => {
    const keepsQuote = h.quoteCurrency === "USD" || h.quoteCurrency === currency;
    const price = keepsQuote || h.close === null ? h.close : toApp(h.close, h.quoteCurrency, currency, h.rate);
    const rateDate = keepsQuote ? undefined : rateDates.get(h.quoteCurrency);
    return { ...asset(h, price, rateDate), quantity: fromFixed(h.quantity), price_currency: keepsQuote ? h.quoteCurrency : currency };
  };
  const coin = (h: PortfolioHolding) => {
    if (h.quoteCurrency === "USD") return asset(h, h.close);
    if (h.quoteCurrency !== currency || h.close === null || usdRate === null) return asset(h, null);
    return asset(h, div(h.close, usdRate.value), usdRate.date);
  };

  return {
    version: 1,
    month,
    as_of: asOf,
    currency,
    usd_rate: usdRate && { value: fromFixed(usdRate.value), date: usdRate.date },
    income: income.map((row) => ({ name: row.name, amount: amount(row.total) })),
    expenses: expenses.map((row) => ({ name: row.name, amount: amount(row.total) })),
    accounts: balances
      .filter((row) => !excludedIds.has(row.account_id))
      .map((row) => ({ name: row.account_name, balance: amount(row.balance) })),
    stocks: holdings.filter((h) => h.kind === "stock" || h.kind === "etf").map(stock),
    coins: holdings.filter((h) => h.kind === "crypto").map(coin),
    sold: soldSymbols,
  };
}
