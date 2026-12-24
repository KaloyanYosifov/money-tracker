import json
import unittest
from datetime import date
from decimal import Decimal

import money_tracker_import as macro


def export(**fields):
    data = {
        "version": 1,
        "month": "2030-03",
        "as_of": "2030-03-31",
        "currency": "EUR",
        "usd_rate": {"value": "0.9", "date": "2030-03-29"},
        "income": [{"name": "Pay", "amount": "1000.50"}],
        "expenses": [],
        "accounts": [{"name": "Bank", "balance": "-5.00"}],
        "stocks": [],
        "coins": [{"symbol": "ABC-USD", "name": "Abc", "price": None, "price_date": None}],
        "sold": [],
    }
    data.update(fields)
    return data


class ParseExport(unittest.TestCase):
    def test_accepts_a_valid_file(self):
        data = macro.parse_export(json.dumps(export()))
        self.assertEqual(data["income"], [{"name": "Pay", "amount": Decimal("1000.50")}])
        self.assertEqual(data["accounts"][0]["balance"], Decimal("-5.00"))
        self.assertEqual(data["as_of"], date(2030, 3, 31))
        self.assertIsNone(data["coins"][0]["price"])

    def assert_problem(self, text, message):
        with self.assertRaisesRegex(macro.ImportProblem, message):
            macro.parse_export(text)

    def test_rejects_text_that_is_not_json(self):
        self.assert_problem("month", "not a Money Tracker export")
        self.assert_problem("[]", "not a Money Tracker export")

    def test_rejects_a_newer_version(self):
        self.assert_problem(json.dumps(export(version=2)), "Update the macro")

    def test_rejects_a_bad_month(self):
        self.assert_problem(json.dumps(export(month="2030-13")), "month")
        self.assert_problem(json.dumps(export(month="March")), "month")

    def test_rejects_a_missing_list(self):
        data = export()
        del data["accounts"]
        self.assert_problem(json.dumps(data), "accounts")

    def test_rejects_a_bad_amount(self):
        self.assert_problem(json.dumps(export(income=[{"name": "Pay", "amount": "1,5"}])), "income")
        self.assert_problem(json.dumps(export(income=[{"name": "Pay", "amount": "NaN"}])), "income")


    def test_rejects_missing_and_wrong_fields(self):
        stock = {"symbol": "AAA", "quantity": "1", "price": "2", "price_date": "2030-03-29", "price_currency": "USD"}
        macro.parse_export(json.dumps(export(stocks=[stock])))
        for key, value in (("price_currency", None), ("price_date", ""), ("symbol", " "), ("quantity", None)):
            self.assert_problem(json.dumps(export(stocks=[{**stock, key: value}])), "stocks")
        del stock["price_date"]
        self.assert_problem(json.dumps(export(stocks=[stock])), "stocks")
        self.assert_problem(json.dumps(export(income=[{"amount": "5"}])), "income")
        self.assert_problem(json.dumps(export(accounts=[{"name": None, "balance": "1"}])), "accounts")
        self.assert_problem(json.dumps(export(sold="ABC")), "sold")
        self.assert_problem(json.dumps(export(income={})), "income")
        self.assert_problem(json.dumps(export(currency=None)), "currency")
        self.assert_problem(json.dumps(export(currency="USD")), "only the app currency EUR")


class FitRows(unittest.TestCase):
    def test_keeps_rows_that_fit(self):
        rows = [("a", Decimal("2")), ("b", Decimal("1"))]
        self.assertEqual(macro.fit_rows(rows, 2), rows)

    def test_puts_the_rest_in_one_row(self):
        rows = [(str(n), Decimal("5")) for n in range(6)]
        rows += [("x", Decimal("0.10")), ("y", Decimal("0.20")), ("z", Decimal("0"))]
        fitted = macro.fit_rows(rows, 7)
        self.assertEqual(fitted[:6], rows[:6])
        self.assertEqual(fitted[6:], [("Other (rest)", Decimal("0.30"))])


class Months(unittest.TestCase):
    def test_source_month(self):
        names = ["General", "2030-01", "2030-03", "2030-07", "Mapping"]
        self.assertEqual(macro.source_month(names, "2030-05"), "2030-03")
        self.assertIsNone(macro.source_month(names, "2030-01"))

    def test_relink(self):
        self.assertEqual(macro.relink("=SUM(C66-$'2030-01'.C66)", "2030-02"), "=SUM(C66-$'2030-02'.C66)")
        self.assertEqual(
            macro.relink("=$'2030-01'.C73/ABS($'2030-01'.C73)", "2030-02"),
            "=$'2030-02'.C73/ABS($'2030-02'.C73)",
        )
        self.assertEqual(macro.relink("=SUM(B3:B10)", "2030-02"), "=SUM(B3:B10)")


class Names(unittest.TestCase):
    def test_coin_key(self):
        self.assertEqual([macro.coin_key(s) for s in ("ABC-USD", "ABC-EUR", "ABC")], ["ABC"] * 3)

    def test_coin_matches(self):
        for name in ("ABC", "abc ", "ABC #2 (H)"):
            self.assertTrue(macro.coin_matches(name, "ABC"), name)
        for name in ("ABC USDC", "ABCD", ""):
            self.assertFalse(macro.coin_matches(name, "ABC"), name)

    def test_resolve_name(self):
        mapping = macro.parse_mapping(
            [("Coin", "XYZ-USD", " Xyz coin "), ("coin", "OLD-USD", "-"), ("coin", "NEW-USD", ""), ("", "", "")]
        )
        self.assertEqual(macro.resolve_name(mapping, "coin", "xyz-usd", "XYZ"), "Xyz coin")
        self.assertIsNone(macro.resolve_name(mapping, "coin", "OLD-USD", "OLD"))
        self.assertEqual(macro.resolve_name(mapping, "coin", "NEW-USD", "NEW"), "NEW")
        self.assertEqual(macro.resolve_name(mapping, "stock", "XYZ-USD", "XYZ-USD"), "XYZ-USD")

    def test_rate_rows(self):
        for formula in ("=PRODUCT(PRODUCT(P3;R3);G3)", "=P3*R3*$G$3"):
            self.assertEqual(macro.rate_rows(formula), {3}, formula)
        for formula in ("=PRODUCT(AE3;AG3)", "=PRODUCT(AE3;$AG$3)", "=PRODUCT(P3;R3)"):
            self.assertEqual(macro.rate_rows(formula), set(), formula)
        self.assertEqual(macro.rate_rows("=PRODUCT(PRODUCT(P3;R3);G30)"), {30})

    def test_named_coins(self):
        mapping = macro.parse_mapping([("coin", "NEW-USD", "abc"), ("coin", "OLD-USD", "-")])
        abc, new = {"symbol": "ABC-USD", "price": Decimal(5)}, {"symbol": "NEW-USD", "price": Decimal(5)}
        coins = macro.named_coins([abc, new, {"symbol": "OLD-USD", "price": None}], mapping)
        self.assertEqual(coins, [("ABC", abc)])
        with self.assertRaisesRegex(macro.ImportProblem, "different prices"):
            macro.named_coins([abc, {**new, "price": Decimal(7)}], mapping)

    def test_named_stocks(self):
        def item(symbol, quantity, currency="USD", price="7"):
            return {
                "symbol": symbol, "quantity": Decimal(quantity), "price": Decimal(price), "price_currency": currency
            }

        mapping = macro.parse_mapping([("stock", "AAA", "Fund"), ("stock", "BBB", "fund"), ("stock", "CCC", "-")])
        stocks = macro.named_stocks([item("AAA", "10"), item("BBB", "5"), item("CCC", "1"), item("DDD", "2")], mapping)
        self.assertEqual([(name, stock["quantity"]) for name, stock in stocks], [("Fund", 15), ("DDD", 2)])
        with self.assertRaisesRegex(macro.ImportProblem, "Fund|fund"):
            macro.named_stocks([item("AAA", "10"), item("BBB", "5", "EUR")], mapping)
        with self.assertRaisesRegex(macro.ImportProblem, "Fund|fund"):
            macro.named_stocks([item("AAA", "10"), item("BBB", "5", price="8")], mapping)


class Report(unittest.TestCase):
    def test_is_old(self):
        self.assertFalse(macro.is_old(date(2030, 3, 24), date(2030, 3, 31)))
        self.assertTrue(macro.is_old(date(2030, 3, 23), date(2030, 3, 31)))

    def test_report_text(self):
        text = macro.report_text({"Old prices": ["ABC", "XYZ"], "Missing prices": []})
        self.assertEqual(text, "Old prices: ABC, XYZ")


if __name__ == "__main__":
    unittest.main()
