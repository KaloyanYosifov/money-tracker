"""LibreOffice macro: imports a month export of Money Tracker into the open workbook."""

import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation

INCOME_ROWS = range(4, 11)
EXPENSE_ROWS = range(4, 21)
ACCOUNT_ROWS = range(47, 54)
ASSET_ROWS = range(3, 31)
LINK_CELLS = ("C70", "D70", "C71", "D71", "C74", "D74")
LABELS = {
    "A11": "Total",
    "D21": "Total",
    "J2": "Name",
    "M2": "Price per share",
    "A46": "Bank Accounts",
    "A57": "Bank assets",
}
RATE_LABEL = "1 dollar"
MAX_COLUMNS = 200

CHECK_COLOR = 0xFFF2A8
NO_COLOR = -1
WRONG_RATE = "Totals that do not use the USD rate in G3, correct the formula"
MAX_PRICE_AGE_DAYS = 7
# com.sun.star.sheet.CellFlags: VALUE, DATETIME, STRING and FORMULA.
CONTENT_FLAGS = 1 | 2 | 4 | 16

MONTH = re.compile(r"\d{4}-(0[1-9]|1[0-2])")
MONTH_LINK = re.compile(r"'\d{4}-\d{2}'")
TOTAL_CELL = re.compile(r"\.\$?C\$?67\b")
RATE_CELL = re.compile(r"(?<![A-Z$])\$?G\$?(\d+)")

# The text fields and the amount fields of each list. A nullable field can be None.
LISTS = {
    "income": (("name",), ("amount",)),
    "expenses": (("name",), ("amount",)),
    "accounts": (("name",), ("balance",)),
    "stocks": (("symbol", "price_currency"), ("quantity", "price")),
    "coins": (("symbol",), ("price",)),
}
NULLABLE = ("price",)


class ImportProblem(Exception):
    """A problem that the user can correct. The workbook did not change."""


def _amount(value):
    number = Decimal(value)
    if not number.is_finite():
        raise ValueError(value)
    return number


def _text(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(value)
    return value


def parse_export(text):
    try:
        data = json.loads(text)
    except ValueError:
        data = None
    if not isinstance(data, dict) or "version" not in data:
        raise ImportProblem("The file is not a Money Tracker export.")
    if data["version"] != 1:
        raise ImportProblem("The file is from a newer version of Money Tracker. Update the macro, then try again.")
    if not MONTH.fullmatch(str(data.get("month"))):
        raise ImportProblem("The file has no correct month. Export the month again.")

    field = "currency"
    try:
        _text(data["currency"])
        if data["currency"] != "EUR":
            raise ImportProblem("The macro supports only the app currency EUR.")
        field = "as_of"
        data["as_of"] = date.fromisoformat(data["as_of"])
        field = "usd_rate"
        if data["usd_rate"] is not None:
            rate = data["usd_rate"]
            data["usd_rate"] = {"value": _amount(rate["value"]), "date": date.fromisoformat(rate["date"])}
        for field, (texts, amounts) in LISTS.items():
            if not isinstance(data[field], list):
                raise ValueError(data[field])
            for row in data[field]:
                for key in texts:
                    _text(row[key])
                for key in amounts:
                    if row[key] is not None or key not in NULLABLE:
                        row[key] = _amount(row[key])
                if "price" in amounts and row["price_date"] is not None:
                    row["price_date"] = date.fromisoformat(row["price_date"])
        field = "sold"
        if not isinstance(data["sold"], list):
            raise ValueError(data["sold"])
        for symbol in data["sold"]:
            _text(symbol)
    except (KeyError, TypeError, ValueError, InvalidOperation):
        raise ImportProblem(f'The "{field}" part of the file is not correct. Export the month again.') from None
    return data


def fit_rows(rows, limit):
    if len(rows) <= limit:
        return rows
    rest = sum((amount for _, amount in rows[limit - 1 :]), Decimal(0))
    return rows[: limit - 1] + [("Other (rest)", rest)]


def source_month(names, month):
    earlier = [name for name in names if MONTH.fullmatch(name) and name < month]
    return max(earlier, default=None)


def relink(formula, month):
    return MONTH_LINK.sub(f"'{month}'", formula)


def normal(name):
    return name.strip().casefold()


def coin_key(symbol):
    return re.sub(r"-(USD|EUR)$", "", symbol)


def coin_matches(name, key):
    return normal(name) == normal(key) or normal(name).startswith(normal(key) + " #")


def parse_mapping(rows):
    return {(normal(kind), normal(app_name)): tab_name.strip() for kind, app_name, tab_name in rows if tab_name.strip()}


def resolve_name(mapping, kind, app_name, default):
    """The name in the tab, or None if the user ignores the app name."""
    name = mapping.get((kind, normal(app_name)), default)
    return None if name == "-" else name


def rate_rows(formula):
    """The rows of column G that a formula points to. The USD rate is in row 3."""
    return {int(row) for row in RATE_CELL.findall(formula)}


def is_old(price_date, as_of):
    return (as_of - price_date).days > MAX_PRICE_AGE_DAYS


def report_text(groups):
    return "\n\n".join(f"{title}: {', '.join(names)}" for title, names in groups.items() if names)


class _Report:
    def __init__(self):
        self.groups = {}

    def add(self, title, name):
        names = self.groups.setdefault(title, [])
        if name not in names:
            names.append(name)


def _is(cell, kind):
    return cell.Type.value == kind


def _mark(cell):
    cell.CellBackColor = CHECK_COLOR


def _write_price(cell, item, name, as_of, report):
    if item["price"] is None:
        report.add("Missing prices, check the old value", name)
        _mark(cell)
        # An empty cell does not count in PRODUCT, so the total would ignore the price.
        if _is(cell, "EMPTY"):
            cell.Value = 0
        return
    cell.Value = float(item["price"])
    if item["price_date"] is None or is_old(item["price_date"], as_of):
        report.add("Old prices", name)
        _mark(cell)


def _check_labels(sheet):
    for address, label in LABELS.items():
        if normal(sheet.getCellRangeByName(address).String) != normal(label):
            raise ImportProblem(f'The tab "{sheet.Name}" must have the label "{label}" in {address}.')
    if not normal(sheet.getCellRangeByName("G2").String).startswith(RATE_LABEL):
        raise ImportProblem(f'The tab "{sheet.Name}" must have a label that starts with "{RATE_LABEL}" in G2.')


def _read_mapping(sheets):
    if not sheets.hasByName("Mapping"):
        return {}
    sheet = sheets.getByName("Mapping")
    cursor = sheet.createCursor()
    cursor.gotoEndOfUsedArea(False)
    last = cursor.RangeAddress.EndRow
    return parse_mapping(
        [tuple(sheet.getCellByPosition(column, row).String for column in range(3)) for row in range(1, last + 1)]
    )


def _coin_rows(sheet):
    """The name, quantity, total and price cells of each row in the coin blocks that has a name."""
    for column in range(MAX_COLUMNS):
        if normal(sheet.getCellByPosition(column, 1).String) != "name":
            continue
        if normal(sheet.getCellByPosition(column + 3, 1).String) != "price per token":
            continue
        for row in ASSET_ROWS:
            cells = [sheet.getCellByPosition(column + offset, row - 1) for offset in range(4)]
            if cells[0].String.strip():
                yield cells


def _stock_rows(sheet):
    """The rows of each stock name in the tab."""
    rows = {}
    for row in ASSET_ROWS:
        name = sheet.getCellRangeByName(f"J{row}").String
        if name.strip():
            rows.setdefault(normal(name), []).append(row)
    return rows


def _used_stock_rows(sheet):
    """The rows with a name or typed data. A row that has only a total formula is free."""

    def is_used(row):
        name, quantity, total, price = (sheet.getCellRangeByName(f"{column}{row}") for column in "JKLM")
        typed = any(not _is(cell, "EMPTY") for cell in (name, quantity, price))
        return typed or _is(total, "VALUE") or _is(total, "TEXT")

    return [row for row in ASSET_ROWS if is_used(row)]


def _check_links(sheets, sheet):
    """Moved rows give wrong totals, so the links between the tabs must be in their places."""
    month = sheet.Name
    if source_month(sheets.ElementNames, month) is not None:
        for address in LINK_CELLS:
            if not MONTH_LINK.search(sheet.getCellRangeByName(address).Formula):
                raise ImportProblem(f'The tab "{month}" must have a link to the previous month in {address}.')
    for row, name in _general_months(sheets).items():
        formula = sheets.getByName("General").getCellRangeByName(f"B{row}").Formula
        if name == month and not (f"'{month}'" in formula and TOTAL_CELL.search(formula)):
            raise ImportProblem(f'The cell B{row} of the tab "General" must point to C67 of the tab "{month}".')


def named_coins(items, mapping):
    """The coins with their tab names. Two coins can share a tab name only with the same price."""
    coins = {}
    for item in items:
        name = resolve_name(mapping, "coin", item["symbol"], coin_key(item["symbol"]))
        if name is None:
            continue
        if coins.setdefault(normal(name), (name, item))[1]["price"] != item["price"]:
            raise ImportProblem(f'Two coins with different prices use the name "{name}". Correct the Mapping tab.')
    return list(coins.values())


def named_stocks(items, mapping):
    """The stocks with their tab names. Stocks with one tab name become one stock with the sum of the quantities."""
    stocks = {}
    for item in items:
        name = resolve_name(mapping, "stock", item["symbol"], item["symbol"])
        if name is None:
            continue
        if normal(name) not in stocks:
            stocks[normal(name)] = (name, dict(item))
            continue
        first = stocks[normal(name)][1]
        if any(first[key] != item[key] for key in ("price", "price_currency")):
            raise ImportProblem(f'Two stocks with different prices use the name "{name}" in the Mapping tab.')
        first["quantity"] += item["quantity"]
    return list(stocks.values())


def _remove_mark(cell):
    if cell.CellBackColor == CHECK_COLOR:
        cell.CellBackColor = NO_COLOR


def _remove_marks(sheet):
    addresses = [f"M{row}" for row in ASSET_ROWS]
    addresses += [f"C{row}" for row in ACCOUNT_ROWS] + ["G3"]
    cells = [sheet.getCellRangeByName(address) for address in addresses]
    cells += [price for _, _, _, price in _coin_rows(sheet)]
    for cell in cells:
        _remove_mark(cell)


def _write_list(sheet, columns, rows, entries):
    first, last = rows[0], rows[-1]
    sheet.getCellRangeByName(f"{columns[0]}{first}:{columns[1]}{last}").clearContents(CONTENT_FLAGS)
    pairs = [(entry["name"], entry["amount"]) for entry in entries]
    for row, (name, amount) in zip(rows, fit_rows(pairs, len(rows))):
        sheet.getCellRangeByName(f"{columns[0]}{row}").String = name
        sheet.getCellRangeByName(f"{columns[1]}{row}").Value = float(amount)


def _write_accounts(sheet, data, mapping, report):
    balances = {}
    ignored = set()
    for account in data["accounts"]:
        name = resolve_name(mapping, "account", account["name"], account["name"])
        if name is None:
            ignored.add(normal(account["name"]))
        else:
            _, total = balances.get(normal(name), (name, Decimal(0)))
            balances[normal(name)] = (name, total + account["balance"])
    for row in ACCOUNT_ROWS:
        name = sheet.getCellRangeByName(f"A{row}").String
        if not name.strip():
            continue
        cell = sheet.getCellRangeByName(f"C{row}")
        if normal(name) in balances:
            cell.Value = float(balances.pop(normal(name))[1])
        elif normal(name) not in ignored:
            _mark(cell)
            report.add("Accounts that are not in the app", name)
    for name, balance in balances.values():
        if balance != 0:
            report.add("Accounts that are not in the tab", name)


def _write_rate(sheet, data, report):
    cell = sheet.getCellRangeByName("G3")
    rate = data["usd_rate"]
    if rate is None:
        _mark(cell)
        report.add("Missing prices, check the old value", "USD rate")
        return
    cell.Value = float(rate["value"])
    sheet.getCellRangeByName("G2").String = f"1 dollar = how many euro ({rate['date'].isoformat()})"
    if is_old(rate["date"], data["as_of"]):
        _mark(cell)
        report.add("Old prices", "USD rate")


def _new_stock_row(sheet, used):
    row = max(used, default=ASSET_ROWS[0]) + 1
    if row not in ASSET_ROWS:
        row = next(r for r in ASSET_ROWS if r not in used)
    if used:
        template = sheet.getCellRangeByName(f"J{max(used)}:M{max(used)}").RangeAddress
        sheet.copyRange(sheet.getCellRangeByName(f"J{row}").CellAddress, template)
        _remove_mark(sheet.getCellRangeByName(f"M{row}"))
    return row


def _write_stocks(sheet, data, stocks, report):
    rows_by_name = _stock_rows(sheet)
    unknown = dict(rows_by_name)
    for name, item in stocks:
        rows = rows_by_name.get(normal(name))
        unknown.pop(normal(name), None)
        if rows is None:
            row = _new_stock_row(sheet, _used_stock_rows(sheet))
            rows_by_name[normal(name)] = rows = [row]
            sheet.getCellRangeByName(f"J{row}").String = name
            sheet.getCellRangeByName(f"M{row}").clearContents(CONTENT_FLAGS)
            report.add("New stock rows", name)
        if len(rows) > 1:
            report.add("Stocks in more than one row, check the quantities", name)
        for row in rows:
            if len(rows) == 1:
                sheet.getCellRangeByName(f"K{row}").Value = float(item["quantity"])
            _write_price(sheet.getCellRangeByName(f"M{row}"), item, name, data["as_of"], report)
            total = f"PRODUCT(K{row};M{row})"
            if item["price_currency"] == "USD":
                total = f"PRODUCT({total};$G$3)"
            sheet.getCellRangeByName(f"L{row}").Formula = f"={total}"
    return unknown


def _write_sold(sheet, sold, unknown, report):
    for name in sold:
        for row in unknown.pop(normal(name), []):
            quantity = sheet.getCellRangeByName(f"K{row}")
            if quantity.Value != 0:
                report.add("Sold stocks, the quantity is now 0", name)
            quantity.Value = 0
    for rows in unknown.values():
        if any(sheet.getCellRangeByName(f"K{row}").Value != 0 for row in rows):
            report.add("Stocks that are not in the app", sheet.getCellRangeByName(f"J{rows[0]}").String)
        if any(rate_rows(sheet.getCellRangeByName(f"L{row}").Formula) - {3} for row in rows):
            report.add(WRONG_RATE, sheet.getCellRangeByName(f"J{rows[0]}").String)


def _write_coins(sheet, data, coins, report):
    found = set()
    for label, quantity, total, price in _coin_rows(sheet):
        match = next((coin for coin in coins if coin_matches(label.String, coin[0])), None)
        if match:
            found.add(match[0])
        rows = rate_rows(total.Formula)
        if rows - {3}:
            report.add(WRONG_RATE, label.String)
        if _is(price, "FORMULA") or (match is None and _is(price, "EMPTY")):
            continue
        if match and rows and not _is(price, "TEXT"):
            _write_price(price, match[1], label.String, data["as_of"], report)
        elif quantity.Value != 0:
            report.add("Prices to type by hand", label.String)
    for name, _ in coins:
        if name not in found:
            report.add("Coins that are not in the tab", name)


def _general_months(sheets):
    """The month of each row in the General tab that has one."""
    if not sheets.hasByName("General"):
        return {}
    sheet = sheets.getByName("General")
    cursor = sheet.createCursor()
    cursor.gotoEndOfUsedArea(False)
    names = {row: sheet.getCellRangeByName(f"A{row}").String.strip() for row in range(2, cursor.RangeAddress.EndRow + 2)}
    return {row: name for row, name in names.items() if MONTH.fullmatch(name)}


def _add_general_row(sheets, month, report):
    if not sheets.hasByName("General"):
        report.add("Rows to add by hand", "General")
        return
    sheet = sheets.getByName("General")
    months = _general_months(sheets)
    if month in months.values():
        return
    last = max(months, default=0)
    row = last + 1
    is_free = all(_is(sheet.getCellRangeByName(f"{column}{row}"), "EMPTY") for column in "ABCD")
    if not months or months[last] > month or not is_free:
        report.add("Rows to add by hand", f"General {month}")
        return
    source = sheet.getCellRangeByName(f"A{last}:D{last}").RangeAddress
    sheet.copyRange(sheet.getCellRangeByName(f"A{row}").CellAddress, source)
    sheet.getCellRangeByName(f"A{row}").String = month
    sheet.getCellRangeByName(f"B{row}").Formula = f"=$'{month}'.C$67"
    sheet.getCellRangeByName(f"C{row}").Formula = f"=(B{row}-B{last})/ABS(B{last})"
    sheet.getCellRangeByName(f"D{row}").Formula = f"=B{row}-B{last}"


def import_into(document, data):
    """Writes the parsed export into the workbook and returns the report groups."""
    sheets = document.Sheets
    month = data["month"]
    exists = sheets.hasByName(month)
    source = month if exists else source_month(sheets.ElementNames, month)
    if source is None:
        raise ImportProblem(f"The workbook has no month tab before {month}, so there is nothing to copy.")

    # All checks come before the first change.
    sheet = sheets.getByName(source)
    for name in (source, "General"):
        # clearContents does nothing on a protected tab and raises no error.
        if sheets.hasByName(name) and sheets.getByName(name).isProtected():
            raise ImportProblem(f'The tab "{name}" is protected. Remove the protection, then try again.')
    _check_labels(sheet)
    _check_links(sheets, sheet)
    mapping = _read_mapping(sheets)
    stocks = named_stocks(data["stocks"], mapping)
    coins = named_coins(data["coins"], mapping)
    new_names = {normal(name) for name, _ in stocks} - set(_stock_rows(sheet))
    if len(_used_stock_rows(sheet)) + len(new_names) > len(ASSET_ROWS):
        raise ImportProblem(f'The stock block of the tab "{source}" has space for {len(ASSET_ROWS)} stocks only.')
    sold = [resolve_name(mapping, "stock", symbol, symbol) for symbol in data["sold"]]

    if not exists:
        sheets.copyByName(source, month, sheet.RangeAddress.Sheet + 1)
        sheet = sheets.getByName(month)
        for address in LINK_CELLS:
            cell = sheet.getCellRangeByName(address)
            if _is(cell, "FORMULA"):
                cell.Formula = relink(cell.Formula, source)

    report = _Report()
    _remove_marks(sheet)
    _write_list(sheet, "AB", INCOME_ROWS, data["income"])
    _write_list(sheet, "DE", EXPENSE_ROWS, data["expenses"])
    _write_accounts(sheet, data, mapping, report)
    _write_rate(sheet, data, report)
    unknown = _write_stocks(sheet, data, stocks, report)
    _write_sold(sheet, [name for name in sold if name is not None], unknown, report)
    _write_coins(sheet, data, coins, report)
    _add_general_row(sheets, month, report)
    return report.groups


def _service(name):
    context = XSCRIPTCONTEXT.getComponentContext()  # noqa: F821
    return context.ServiceManager.createInstanceWithContext(name, context)


def _show(document, text):
    from com.sun.star.awt.MessageBoxButtons import BUTTONS_OK
    from com.sun.star.awt.MessageBoxType import INFOBOX

    # Without an open document, LibreOffice gives the Start Center, which has no controller.
    controller = getattr(document, "CurrentController", None)
    frame = controller.Frame if controller else XSCRIPTCONTEXT.getDesktop().getCurrentFrame()  # noqa: F821
    window = frame.ContainerWindow
    _service("com.sun.star.awt.Toolkit").createMessageBox(window, INFOBOX, BUTTONS_OK, "Money Tracker", text).execute()


def _pick_file():
    import uno

    picker = _service("com.sun.star.ui.dialogs.FilePicker")
    picker.appendFilter("Money Tracker export (*.json)", "*.json")
    if picker.execute() != 1:
        return None
    return uno.fileUrlToSystemPath(picker.SelectedFiles[0])


def import_month(*_args):
    """Imports a month export of Money Tracker into this workbook."""
    document = XSCRIPTCONTEXT.getDocument()  # noqa: F821
    supports = getattr(document, "supportsService", None)
    if not supports or not supports("com.sun.star.sheet.SpreadsheetDocument"):
        _show(document, "Open your workbook first, then run the macro again.")
        return
    path = _pick_file()
    if path is None:
        return
    try:
        with open(path, encoding="utf-8") as file:
            data = parse_export(file.read())
        report = report_text(import_into(document, data))
    except (ImportProblem, OSError, UnicodeDecodeError) as problem:
        _show(document, f"{problem}\n\nThe workbook did not change.")
        return
    except Exception as error:
        _show(document, f"The import failed: {error}\n\nClose the workbook without saving, then open it again.")
        return
    document.CurrentController.setActiveSheet(document.Sheets.getByName(data["month"]))
    _show(document, f"{data['month']} is ready. Check it, then save the workbook.\n\n{report}".strip())


g_exportedScripts = (import_month,)
