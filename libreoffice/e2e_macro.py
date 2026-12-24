"""Test macro for a headless LibreOffice. e2e_test.sh runs it."""

import json
import os
import sys
import traceback

sys.path.insert(0, os.environ["MT_E2E_SCRIPTS"])

import money_tracker_import as macro  # noqa: E402

YELLOW = macro.CHECK_COLOR
BLUE = 0x0000FF


def put(sheet, cells):
    for address, value in cells.items():
        cell = sheet.getCellRangeByName(address)
        if isinstance(value, str) and value.startswith("="):
            cell.Formula = value
        elif isinstance(value, str):
            cell.String = value
        else:
            cell.Value = value


def usd_total(quantity, price, rate="G3"):
    return f"=PRODUCT(PRODUCT({quantity};{price});{rate})"


def fill_month(sheet, previous):
    put(
        sheet,
        {
            "A1": "Income", "A4": "Old pay", "B4": 900, "A5": "Refund", "B5": 50,
            "A11": "Total", "B11": "=SUM(B3:B10)",
            "D1": "Expense", "D4": "Rent", "E4": 500, "D5": "Food", "E5": 100, "D6": "Fun", "E6": 20,
            "D21": "Total", "E21": "=SUM(E3:E20)",
            "G2": "1 dollar = how many euro (old)", "G3": 0.8,
            "J2": "Name", "K2": "Amount", "L2": "Total", "M2": "Price per share",
            "J4": "AAA", "K4": 10, "L4": usd_total("K4", "M4", "G4"), "M4": 100,
            "J5": "BBB", "K5": 5, "L5": usd_total("K5", "M5"), "M5": 10,
            "J6": "MANUAL", "K6": 1, "L6": usd_total("K6", "M6", "G5"), "M6": 7,
            "O2": "Name", "P2": "Amount", "Q2": "Total", "R2": "Price per token",
            "O3": "ABC #1 (H)", "P3": 2, "Q3": usd_total("P3", "R3"), "R3": 1000,
            "O4": "Xyz coin", "P4": 3, "Q4": usd_total("P4", "R4"), "R4": 5,
            "O5": "EUR", "P5": 1, "Q5": "=PRODUCT(P5;R5)", "R5": 300,
            "O6": "Tiny", "P6": 100, "Q6": usd_total("P6", "R6"), "R6": 0.01,
            "O7": "NIL", "P7": 1, "Q7": usd_total("P7", "R7"), "R7": 4,
            "O8": "BAD", "P8": 1, "Q8": usd_total("P8", "R8", "G4"), "R8": 2,
            "O9": "TXT", "P9": 1, "Q9": "=0*G3", "R9": "n/a",
            "T2": "Name", "U2": "Amount", "V2": "Total", "W2": "Price per token",
            "T3": "ABC", "U3": 1, "V3": usd_total("U3", "W3"), "W3": "=R3",
            "A35": "Laptop", "B35": 200, "A38": "Total", "B38": "=SUM(B31:B36)",
            "A46": "Bank Accounts", "A47": "Bank", "C47": 1000, "A48": "Wallet", "C48": 40,
            "A49": "Exchange", "C49": 60, "A57": "Bank assets", "C57": "=SUM(C47:C53)",
            "C58": "=SUM(Q3:Q30)+SUM(V3:V30)", "C59": "=SUM(L3:L30)",
            "C66": "=SUM(C57:C62)", "C67": "=C66-B38",
            "C73": "=B11-E21",
        },
    )
    sheet.getCellRangeByName("K5").CellBackColor = BLUE
    sheet.getCellRangeByName("C48").CellBackColor = YELLOW
    if previous:
        put(
            sheet,
            {
                "C70": f"=C66-$'{previous}'.C66", "D70": f"=C70/$'{previous}'.C66",
                "C71": f"=C67-$'{previous}'.C67", "D71": f"=C71/$'{previous}'.C67",
                "C74": f"=C73-MAX(0;$'{previous}'.C73)",
                "D74": f"=(C73-MAX(0;$'{previous}'.C73))/ABS($'{previous}'.C73)",
            },
        )


def make_workbook(document):
    sheets = document.Sheets
    sheets.getByIndex(0).Name = "General"
    for index, (month, previous) in enumerate([("2030-01", None), ("2030-02", "2030-01")], start=1):
        sheets.insertNewByName(month, index)
        fill_month(sheets.getByName(month), previous)
    sheets.insertNewByName("Mapping", 3)
    put(
        sheets.getByName("Mapping"),
        {
            "A1": "Type", "B1": "App name", "C1": "Tab name",
            "A2": "coin", "B2": "XYZ1-USD", "C2": "Xyz coin",
            "A3": "account", "B3": "Hidden", "C3": "-",
        },
    )
    put(
        sheets.getByName("General"),
        {
            "A1": "Date", "B1": "Assets",
            "A2": "2030-01", "B2": "=$'2030-01'.C$67", "C2": 0, "D2": 0,
            "A3": "2030-02", "B3": "=$'2030-02'.C$67", "C3": "=(B3-B2)/ABS(B2)", "D3": "=B3-B2",
        },
    )


def stock(symbol, quantity, price, price_date="2030-03-29", currency="USD"):
    return {
        "symbol": symbol, "name": symbol, "quantity": quantity,
        "price": price, "price_date": price_date, "price_currency": currency,
    }


def coin(symbol, price, price_date="2030-03-31"):
    return {"symbol": symbol, "name": symbol, "price": price, "price_date": price_date}


def export(**fields):
    data = {
        "version": 1,
        "month": "2030-03",
        "as_of": "2030-03-31",
        "currency": "EUR",
        "usd_rate": {"value": "0.9", "date": "2030-03-29"},
        "income": [{"name": "New pay", "amount": "1200.50"}],
        "expenses": [{"name": "Rent", "amount": "510"}, {"name": "Food", "amount": "90.25"}],
        "accounts": [
            {"name": "bank", "balance": "2000.00"},
            {"name": "Wallet", "balance": "-5.00"},
            {"name": "Hidden", "balance": "777.00"},
            {"name": "Savings", "balance": "10.00"},
            {"name": "Closed", "balance": "0.00"},
        ],
        "stocks": [
            stock("AAA", "12", "110"),
            stock("CCC", "4", "25", currency="EUR"),
            stock("DDD", "1", "50", price_date="2030-03-01"),
            stock("EEE", "2", None, price_date=None),
            stock("FFF", "1", "0"),
        ],
        "coins": [
            coin("ABC-USD", "2000"),
            coin("XYZ1-USD", "6"),
            coin("EUR-USD", "1"),
            coin("NIL-USD", None, None),
            coin("FAR-USD", "3"),
            coin("BAD-USD", "8"),
            coin("TXT-USD", "8"),
        ],
        "sold": ["BBB"],
    }
    data.update(fields)
    return macro.parse_export(json.dumps(data))


def equal(actual, expected, what=""):
    if isinstance(expected, float):
        assert abs(actual - expected) < 1e-9, f"{what}: {actual!r} is not {expected!r}"
    else:
        assert actual == expected, f"{what}: {actual!r} is not {expected!r}"


def values(sheet, cells):
    for address, expected in cells.items():
        cell = sheet.getCellRangeByName(address)
        actual = cell.String if isinstance(expected, str) else cell.Value
        equal(actual, float(expected) if isinstance(expected, int) else expected, f"{sheet.Name}.{address}")


def formula(sheet, address):
    return sheet.getCellRangeByName(address).Formula


def color(sheet, address):
    return sheet.getCellRangeByName(address).CellBackColor


def snapshot(sheet):
    return [row for row in sheet.getCellRangeByName("A1:X80").FormulaArray]


def rejects(document, data, message):
    names = document.Sheets.ElementNames
    before = [snapshot(document.Sheets.getByName(name)) for name in names]
    try:
        macro.import_into(document, data)
    except macro.ImportProblem as problem:
        assert message in str(problem), problem
    else:
        raise AssertionError(f"no problem with {message!r}")
    equal(document.Sheets.ElementNames, names, "tabs")
    equal([snapshot(document.Sheets.getByName(name)) for name in names], before, "cells")


def check_problems(document):
    source = document.Sheets.getByName("2030-02")
    source.getCellRangeByName("A11").String = "Sum"
    rejects(document, export(), "A11")
    source.getCellRangeByName("A11").String = "Total"
    rejects(document, export(stocks=[stock(f"S{n}", "1", "1") for n in range(29)]), "28 stocks")

    source.protect("")
    rejects(document, export(), "protected")
    source.unprotect("")

    source.Rows.insertByIndex(60, 1)
    rejects(document, export(), "C70")
    source.Rows.removeByIndex(60, 1)

    general = document.Sheets.getByName("General")
    link = formula(general, "B3")
    general.getCellRangeByName("B3").Formula = "=$'2030-02'.C66"
    rejects(document, export(), "B3")
    general.getCellRangeByName("B3").Formula = link
    rejects(document, export(month="2030-01", as_of="2030-01-31") | {"month": "2029-12"}, "nothing to copy")


def check_new_month(document):
    sheets = document.Sheets
    source = snapshot(sheets.getByName("2030-02"))
    report = macro.import_into(document, export())
    equal(sheets.ElementNames, ("General", "2030-01", "2030-02", "2030-03", "Mapping"), "tabs")
    equal(snapshot(sheets.getByName("2030-02")), source, "source tab")

    sheet = sheets.getByName("2030-03")
    for address in macro.LINK_CELLS:
        assert "2030-02" in formula(sheet, address) and "2030-01" not in formula(sheet, address), address
        equal(sheet.getCellRangeByName(address).getError(), 0, address)

    values(sheet, {"A4": "New pay", "B4": 1200.5, "A5": "", "B5": 0, "B11": 1200.5})
    values(sheet, {"D4": "Rent", "D5": "Food", "E5": 90.25, "D6": "", "E6": 0, "E21": 600.25})
    values(sheet, {"A35": "Laptop", "B35": 200})

    values(sheet, {"C47": 2000, "C48": -5, "C49": 60, "A50": "", "C57": 2055})
    equal((color(sheet, "C48"), color(sheet, "C49")), (-1, YELLOW), "account colors")

    values(sheet, {"G2": "1 dollar = how many euro (2030-03-29)", "G3": 0.9})
    values(sheet, {"K4": 12, "M4": 110, "L4": 1188.0})
    values(sheet, {"K5": 0, "M5": 10, "K6": 1, "M6": 7})
    values(sheet, {"J7": "CCC", "K7": 4, "M7": 25, "L7": 100})
    values(sheet, {"J8": "DDD", "K8": 1, "M8": 50, "L8": 45.0})
    values(sheet, {"J9": "EEE", "K9": 2, "M9": 0, "L9": 0})
    equal([color(sheet, f"M{row}") for row in range(4, 11)], [-1, -1, -1, -1, YELLOW, YELLOW, -1], "stock colors")
    equal(color(sheet, "K5"), BLUE, "own color")
    for row in (4, 8):
        assert formula(sheet, f"L{row}").endswith("$G$3)"), formula(sheet, f"L{row}")

    values(sheet, {"P3": 2, "R3": 2000, "W3": 2000, "R4": 6, "R5": 300, "R6": 0.01, "R7": 4, "R8": 8, "R9": "n/a"})
    equal(formula(sheet, "W3"), "=R3", "price formula")
    equal(color(sheet, "R7"), YELLOW, "missing coin price")
    stocks = 1188.0 + 0 + 7 + 100 + 45 + 0
    coins = 2 * 2000 * 0.9 + 3 * 6 * 0.9 + 300 + 100 * 0.01 * 0.9 + 4 * 0.9 + 8 + 2000 * 0.9
    values(sheet, {"C58": coins, "C59": stocks, "C66": 2055 + coins + stocks})

    equal(
        report,
        {
            "Accounts that are not in the app": ["Exchange"],
            "Accounts that are not in the tab": ["Savings"],
            "Old prices": ["DDD"],
            "Missing prices, check the old value": ["EEE", "NIL"],
            "New stock rows": ["CCC", "DDD", "EEE", "FFF"],
            "Sold stocks, the quantity is now 0": ["BBB"],
            "Stocks that are not in the app": ["MANUAL"],
            "Prices to type by hand": ["EUR", "Tiny", "TXT"],
            "Totals that do not use the USD rate in G3, correct the formula": ["MANUAL", "BAD"],
            "Coins that are not in the tab": ["FAR"],
        },
        "report",
    )

    general = sheets.getByName("General")
    total = sheet.getCellRangeByName("C67").Value
    before = general.getCellRangeByName("B3").Value
    values(general, {"A4": "2030-03", "B4": total, "C4": (total - before) / before, "D4": total - before, "A5": ""})


def check_second_import(document):
    sheets = document.Sheets
    expenses = [{"name": f"E{n}", "amount": "1.10"} for n in range(20)]
    data = export(income=[{"name": "New pay", "amount": "1300"}], expenses=expenses, usd_rate=None)
    report = macro.import_into(document, data)
    equal(sheets.ElementNames, ("General", "2030-01", "2030-02", "2030-03", "Mapping"), "tabs")
    sheet = sheets.getByName("2030-03")
    values(sheet, {"B4": 1300, "D19": "E15", "D20": "Other (rest)", "E20": 4.4, "D21": "Total", "E21": 22.0})
    values(sheet, {"G3": 0.9, "J9": "EEE", "J11": "", "K7": 4})
    equal(color(sheet, "G3"), YELLOW, "rate color")
    assert "USD rate" in report["Missing prices, check the old value"], report
    assert "2030-02" in formula(sheet, "C70"), formula(sheet, "C70")
    values(sheets.getByName("General"), {"A4": "2030-03", "A5": ""})


def check_old_rate_and_general_gap(document):
    sheets = document.Sheets
    general = sheets.getByName("General")
    put(general, {"D5": "note"})
    data = export(month="2030-04", as_of="2030-04-30")
    report = macro.import_into(document, data)
    sheet = sheets.getByName("2030-04")
    equal(color(sheet, "G3"), YELLOW, "old rate color")
    assert "USD rate" in report["Old prices"], report
    assert "2030-03" in formula(sheet, "C70"), formula(sheet, "C70")
    equal(report["Rows to add by hand"], ["General 2030-04"], "General")
    values(general, {"A5": "", "D5": "note"})

    put(general, {"D5": "", "A6": "2030-04", "B6": "=$'2030-04'.C$67"})
    macro.import_into(document, data)
    values(general, {"A5": "", "A7": ""})


def check_unnamed_stock_row(document):
    sheet = document.Sheets.getByName("2030-04")
    put(sheet, {"K11": 42, "M11": 3})
    macro.import_into(document, export(month="2030-04", as_of="2030-04-30", stocks=[stock("GGG", "1", "1")]))
    values(sheet, {"J11": "", "K11": 42, "M11": 3, "J12": "GGG", "K12": 1})


def run(*_args):
    from com.sun.star.beans import PropertyValue

    hidden = PropertyValue()
    hidden.Name = "Hidden"
    hidden.Value = True
    document = None
    try:
        desktop = XSCRIPTCONTEXT.getDesktop()  # noqa: F821
        document = desktop.loadComponentFromURL("private:factory/scalc", "_blank", 0, (hidden,))
        make_workbook(document)
        check_problems(document)
        check_new_month(document)
        check_second_import(document)
        check_old_rate_and_general_gap(document)
        check_unnamed_stock_row(document)
        result = "OK"
    except Exception:
        result = traceback.format_exc()
    finally:
        if document is not None:
            document.close(True)
    path = os.environ["MT_E2E_RESULT"]
    with open(path + ".tmp", "w", encoding="utf-8") as file:
        file.write(result + "\n")
    os.replace(path + ".tmp", path)


g_exportedScripts = (run,)
