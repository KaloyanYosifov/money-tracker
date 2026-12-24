# LibreOffice Month Export Implementation Plan

**Goal:** Let a user export one calendar month from the web app and import it into a LibreOffice workbook as a new month tab that keeps the manual rows of the previous tab.

**Architecture:** The web app builds a JSON file from its local database and downloads it. A Python macro in LibreOffice reads the file, copies the latest earlier month tab, and changes only the cells that the app has data for. The macro keeps its logic in pure functions, so that `python3 -m unittest` tests it without LibreOffice, and a headless LibreOffice run tests the workbook changes.

**Tech Stack:** Expo web, TypeScript, PowerSync, Jest, Playwright, Python 3 (standard library only), LibreOffice UNO, Make.

---

## Context

### Rules for this plan

- This is a public repo. All tests, fixtures and docs use made-up names, symbols, quantities and prices. Do not copy a value or a name from a real workbook.
- Do not add an `.ods` file to git. The tests make their workbook in a temporary directory. Name each file in `git add`, and do not use `git add .`.
- Version 1 does not include wallets in the app, an export from iOS, or changes to old tabs. The only old cells that the macro changes are in the tab of the exported month, when that tab exists already.

### Layout of a month tab

The tab name is `YYYY-MM`. The macro uses these fixed positions:

| Block | Position |
|---|---|
| Income | names `A4:A10`, amounts `B4:B10`, label `Total` in `A11` |
| Expenses | names `D4:D20`, amounts `E4:E20`, label `Total` in `D21` |
| USD rate | label in `G2` (starts with `1 dollar`), value in `G3`: app currency units for one dollar |
| Stocks | header row 2 with `Name` in `J2` and `Price per share` in `M2`. Rows 3 to 30: name `J`, quantity `K`, total `L`, price `M` |
| Coin blocks | each `Name` in row 2 with `Price per token` three columns to the right. Rows 3 to 30: name, quantity, total, price |
| Bank accounts | label `Bank Accounts` in `A46`, names `A47:A53`, balances `C47:C53`, label `Bank assets` in `A57` |
| Links to the previous month | formulas in `C70`, `D70`, `C71`, `D71`, `C74`, `D74` |

The `General` tab has one row for each month: the month in `A` (text), the total of the month tab (`C67`) in `B`, the relative change in `C` and the absolute change in `D`.

### Data file

The file name is `money-tracker-YYYY-MM.json`. All amounts, quantities, prices and rates are decimal strings with `.` as the separator.

| Field | Contents |
|---|---|
| `version` | the number 1 |
| `month` | `YYYY-MM` |
| `as_of` | the last day of the month, or today if the month is not complete |
| `currency` | the app currency |
| `usd_rate` | `value` (app currency units for one dollar) and `date`, or null |
| `income` | list of `name` and `amount`, largest first |
| `expenses` | list of `name` and `amount`, largest first |
| `accounts` | list of `name` and `balance` |
| `stocks` | list of `symbol`, `name`, `quantity`, `price`, `price_date` and `price_currency` |
| `coins` | list of `symbol`, `name`, `price`, `price_date`. The price is in USD |
| `sold` | symbols of stocks that were traded on or before `as_of` and have the quantity 0 |

- A month is a calendar month. The setting `month_start_day` does not change it.
- Income uses the transaction name, because the workbook lists the sources. An income without a name uses the category name. Expenses use the category name.
- An account with `exclude_from_carry_over` has no balance in the app (`carryOver` returns 0 for it), so the file does not contain it.
- Stocks are the kinds `stock` and `etf`. A stock in USD or in the app currency keeps its quote price. A stock in a third currency gets its price in the app currency.
- `price_date` of a converted price is the older of the close date and the rate date.
- `price` and `price_date` are null when the app has no close, or no rate for the conversion.

### Rules of the macro

- **Tab:** if the tab of the month exists, the macro updates it. If it does not exist, the macro copies the latest earlier month tab, puts the copy directly after it, and names it.
- **Currency:** the macro supports only the app currency EUR.
- **Check before write:** the macro first checks the file, the labels and the previous month links of the source tab, its `General` row, and that these two tabs are not protected. If a check fails, it shows the reason and changes nothing.
- **Names:** an optional tab `Mapping` has the columns `Type` (`account`, `stock` or `coin`), `App name` and `Tab name`. The tab name `-` means "ignore". Without a mapping row, the key is the account name, the stock symbol, or the coin symbol without its `-USD` or `-EUR` suffix. The comparison ignores upper and lower case and outer spaces.
- **Coin names:** a row matches a coin if its name is equal to the key, or starts with the key, a space and `#`. For example, `ABC` matches `ABC` and `ABC #2 (H)`, but not `ABC USDC`.
- **Check color:** the macro uses the background color `#FFF2A8` for a cell that the user must check. At the start of each run, it removes this color from the cells that it can write. It does not change other colors.
- **Old price:** a price or the USD rate is old if its date is more than 7 days before `as_of`. The macro writes it and colors it.
- **Rate cell:** a total that points to a `G` cell other than `G3` is wrong. The macro corrects the totals of the stocks that it updates. It reports the other stocks and the coins, and it does not change their totals.
- **Same name:** accounts or stocks that have the same tab name count as one, with the sum of their balances or quantities. Coins can share a tab name only with the same price. If two such stocks or coins have different prices or price currencies, the import stops before the first change.
- **Report:** the report also lists new stock rows, and sold stocks whose quantity changed to 0. It does not list a coin with the quantity 0.

## File Structure

| File | Responsibility |
|---|---|
| `libreoffice/money_tracker_import.py` | The macro: pure functions, workbook changes and the user entry point `import_month` |
| `libreoffice/test_money_tracker_import.py` | Unit tests of the pure functions |
| `libreoffice/e2e_macro.py` | Test macro: makes a made-up workbook in LibreOffice, runs the import and checks the cells |
| `libreoffice/e2e_test.sh` | Runs `e2e_macro.py` in a headless LibreOffice with a temporary profile |
| `app/src/data/queries.ts` | New query `incomeByName`, exported `nextDay` |
| `app/src/data/portfolio.ts` | New `loadPortfolioAt`: the portfolio on a past date |
| `app/src/domain/period.ts` | New `calendarMonth` and `recentMonths` |
| `app/src/export/monthExport.ts` | Builds the data file |
| `app/src/export/downloadJson.ts`, `.web.ts`, `.native.ts` | Saves a JSON file from the browser |
| `app/src/ui/screens/TransactionList.tsx` | The Export button and its month menu |
| `e2e/web/export.spec.ts` | Download in a real browser |
| `Makefile`, `.github/workflows/ci.yml`, `README.md` | Install and test commands, docs |

---

### Task 1: Prove the macro method in LibreOffice

This task answers two questions before the rest of the work: does a macro run in a headless LibreOffice, and do the links in a copied tab continue to work?

**Files:**
- Create: `libreoffice/e2e_macro.py`
- Create: `libreoffice/e2e_test.sh`
- Type: backend

- [ ] **Step 1: Write the runner**

In `libreoffice/e2e_test.sh`, use `set -euo pipefail`. Read the LibreOffice binary from `SOFFICE`, with the default `/Applications/LibreOffice.app/Contents/MacOS/soffice`. Make a temporary directory with `mktemp -d` and remove it with a `trap`. Copy the `.py` files of `libreoffice/` into `<temporary directory>/profile/user/Scripts/python/`.

Start LibreOffice with `--headless`, `--norestore`, `-env:UserInstallation=file://<temporary directory>/profile`, and the macro URL `vnd.sun.star.script:e2e_macro.py$run?language=Python&location=user`. Pass the path of a result file in the environment variable `MT_E2E_RESULT`. Start it in the background, wait up to 120 seconds for the result file, then stop only the process that the script started. Print the result file. Exit with 0 only if its last line is `OK`.

- [ ] **Step 2: Write the smallest test macro**

In `libreoffice/e2e_macro.py`, add `run`. It gets the desktop from `XSCRIPTCONTEXT` and makes a hidden Calc document with the tabs `2030-01` and `2030-02`. In `2030-02`, `C66` is 100 and `C70` is `=SUM(C66-$'2030-01'.C66)`. In `2030-01`, `C66` is 40.

It copies `2030-02` to `2030-03` with `copyByName`. It asserts that `C70` in `2030-03` has the value 60 and that its formula contains `2030-01`. Then it replaces `2030-01` with `2030-02` in that formula, sets `C66` in `2030-03` to 130, and asserts that `C70` is 30. It writes `OK` or the traceback to `MT_E2E_RESULT`, closes the document and stops the desktop.

- [ ] **Step 3: Run it**

Run: `chmod +x libreoffice/e2e_test.sh && ./libreoffice/e2e_test.sh`
Expected: the last line is `OK` and the exit code is 0.

If LibreOffice does not run the macro, or macOS stops the process, stop here and tell the user. Do not start Task 2. The other option is a LibreOffice Basic macro, and that changes Tasks 2 to 5.

### Task 2: Pure functions of the macro

**Files:**
- Create: `libreoffice/money_tracker_import.py`
- Test: `libreoffice/test_money_tracker_import.py`
- Type: backend

The module must import without LibreOffice, so put each `uno` import inside the function that uses it. Use only the standard library, and syntax that Python 3.9 accepts.

- [ ] **Step 1: Write the failing tests**

In `libreoffice/test_money_tracker_import.py`, use `unittest` and add these cases:

- `parse_export`: accepts a valid file. Raises `ImportProblem` with a readable message for text that is not JSON, for `version` 2 (the message tells the user to update the macro), for a `month` that is not `YYYY-MM`, and for a missing list.
- `fit_rows`: returns rows unchanged if they fit. With 9 rows and the limit 7, returns the first 6 rows and one row `Other (rest)` with the sum of the last 3. The sum of `0.10` and `0.20` is exactly `0.30` (use `Decimal`).
- `source_month`: from `General`, `2030-01`, `2030-03` and `Mapping` for the month `2030-05`, returns `2030-03`. Returns `None` if no earlier month exists.
- `relink`: in `=SUM(C66-$'2030-01'.C66)`, replaces `2030-01` with `2030-02`. A formula with two links changes both. A formula without a month link does not change.
- `coin_key`: `ABC-USD` gives `ABC`, `ABC-EUR` gives `ABC`, and `ABC` gives `ABC`.
- `coin_matches`: true for `ABC`, `abc ` and `ABC #2 (H)` with the key `ABC`. False for `ABC USDC`, `ABCD` and an empty name.
- `Mapping lookup`: `resolve_name(mapping, "coin", "XYZ-USD", default)` returns the mapped name, the default if no row exists, and `None` if the tab name is `-`. A row with an empty tab name counts as no row.
- `is_old`: false for 7 days before `as_of`, true for 8 days.
- `report_text`: contains one line for each group that has entries, and no line for an empty group.

- [ ] **Step 2: Run the tests to verify that they fail**

Run: `python3 -m unittest discover -s libreoffice -v`
Expected: FAIL with `No module named 'money_tracker_import'`

- [ ] **Step 3: Write the functions**

In `libreoffice/money_tracker_import.py`, add `ImportProblem` and the functions from Step 1 with the behavior that the tests and the section "Rules of the macro" describe. Put the cell positions from "Layout of a month tab" in constants at the top of the file.

- [ ] **Step 4: Run the tests to verify that they pass**

Run: `python3 -m unittest discover -s libreoffice -v`
Expected: `OK`

### Task 3: Copy the tab and fill income, expenses and bank accounts

**Files:**
- Modify: `libreoffice/money_tracker_import.py`
- Modify: `libreoffice/e2e_macro.py`
- Type: backend

- [ ] **Step 1: Replace the test macro with a made-up workbook**

In `libreoffice/e2e_macro.py`, replace the document from Task 1 with a function that builds a workbook with `General`, `2030-01` and `2030-02` in the layout from the Context section. Use made-up values: two income rows, three expense rows, two stocks, one coin block with `ABC #1 (H)` and one with `ABC`, three bank accounts, one liability in `A35:B35`, and the total formulas. The price of the second `ABC` row is a formula that points to the first one. `General` has a row for each of the two months.

Call `import_into(document, data)` with a data file for `2030-03` and assert:

- The tab `2030-03` is directly after `2030-02`, and the liability has its old value.
- The six link formulas contain `2030-02` and not `2030-01`.
- Income and expenses have only the rows of the file, and the totals in `B11` and `E21` are correct.
- With 20 expense rows, `D20` is `Other (rest)` and `D21` is still `Total`.
- An account in both the file and the tab has the new balance. An account that is only in the tab keeps its value, gets the check color and is in the report. An account that is only in the file, with a balance other than 0, is not in the tab but is in the report.
- `General` has a new row `2030-03`. Its `B` equals `C67` of the new tab.
- The tab `2030-02` has the same values and formulas as before.
- A second call with a changed salary updates the same tab. There is still one `2030-03` tab and one `General` row for it.
- With a wrong label in `A11` of the source tab, the call raises `ImportProblem` and the workbook has no new tab.

- [ ] **Step 2: Run it to verify that it fails**

Run: `./libreoffice/e2e_test.sh`
Expected: exit code 1 with `import_into` not defined

- [ ] **Step 3: Implement `import_into`**

In `libreoffice/money_tracker_import.py`, add `import_into(document, data)`. It returns the report groups. The order is:

1. Find the target tab or the source tab. If there is no earlier month tab, raise `ImportProblem`. Check the labels from the layout table on that tab.
2. Read the `Mapping` tab if it exists.
3. If the target tab does not exist, copy the source tab to the position after it and change the six links with `relink`. The old month in the links is the month that the formula contains.
4. Remove the check color from the cells that the macro can write.
5. Clear the values, text and formulas of `A4:B10` and `D4:E20`, keep the formats, and write the rows from `fit_rows`.
6. Write the balances of the matching accounts into `C47:C53`. Color and report the accounts that did not match, as in Step 1. Do not report an account that the mapping ignores.
7. If `General` has no row for the month and the month is later than its last row, copy the last row to the next row, for the formats. Then set the month as text, `B` to `=$'<month>'.C$67`, `C` to the change divided by `ABS` of the previous total, and `D` to the change. If the month is earlier than the last row, or the next row is not empty, do not add a row, and report it.

- [ ] **Step 4: Run it to verify that it passes**

Run: `./libreoffice/e2e_test.sh`
Expected: the last line is `OK`

### Task 4: Fill stocks, coin prices and the USD rate

**Files:**
- Modify: `libreoffice/money_tracker_import.py`
- Modify: `libreoffice/e2e_macro.py`
- Type: backend

- [ ] **Step 1: Add the failing checks**

In `libreoffice/e2e_macro.py`, add these assertions:

- `G3` has the rate from the file, and `G2` is `1 dollar = how many euro (<date of the rate>)`. With `usd_rate` null, `G3` keeps its value, gets the check color and is in the report.
- A stock in both the file and the tab has the new quantity and price. Its total formula points to `$G$3`, also if the old formula pointed to `G4`.
- A stock with `price_currency` equal to the app currency has a total of quantity times price, without the rate.
- A stock that is only in the file is in the row after the last stock, or in an empty row above it if the block is full to row 30. It has a total formula and the formats of the last stock.
- A stock in `sold` has the quantity 0. A stock that is only in the tab keeps its values and is in the report.
- With 29 stocks in the file, the call raises `ImportProblem` before it changes the workbook.
- The typed price of `ABC #1 (H)` is new, and its quantity did not change. The price cell of the second `ABC` row still has its formula and shows the new price.
- A coin that the `Mapping` tab connects to a different tab name gets its price.
- A coin row with a typed price and a total formula that does not contain `G` followed by a row number keeps its price and is in the report, because its price is not in USD.
- A stock or coin with a null price keeps the old price, gets the check color and is in the report. An old price is written, gets the check color and is in the report.
- `C59` and `C66` equal the values that you calculate from the test data.

- [ ] **Step 2: Run it to verify that it fails**

Run: `./libreoffice/e2e_test.sh`
Expected: exit code 1 with the first failed assertion on `G3`

- [ ] **Step 3: Implement the changes**

In `import_into`, add the check for the number of stock rows to the checks before the first write. The count is the rows that are in use plus the new stocks, and the limit is 28.

Then write the rate, the stocks and the coins. For the total of a stock in USD, use `=PRODUCT(PRODUCT(K<row>;M<row>);$G$3)`. For a stock in any other price currency, use `=PRODUCT(K<row>;M<row>)`. For coins, find the blocks through the headers in row 2, and write only price cells whose type is a value and not a formula. Never write a coin name, quantity or total.

Put coin rows with a typed price and no coin in the file into one report group, "Prices to type by hand".

- [ ] **Step 4: Run all macro tests**

Run: `python3 -m unittest discover -s libreoffice -v && ./libreoffice/e2e_test.sh`
Expected: `OK` from both commands

### Task 5: Menu entry of the macro and install command

**Files:**
- Modify: `libreoffice/money_tracker_import.py`
- Modify: `Makefile`
- Modify: `.github/workflows/ci.yml`
- Type: backend

- [ ] **Step 1: Add the entry point**

Add `import_month(*args)` and `g_exportedScripts = (import_month,)`. The function gets the open document from `XSCRIPTCONTEXT`. If it is not a Calc document, it shows "Open your workbook first, then run the macro again." It opens a file picker with a filter for `*.json`. If the user cancels, it stops without a message.

It then calls `parse_export` and `import_into`, makes the month tab active, and shows the report in a message box. The first line is `<month> is ready. Check it, then save the workbook.` For `ImportProblem`, it shows the message and "The workbook did not change." For any other error, it shows the error and "Close the workbook without saving, then open it again."

- [ ] **Step 2: Add the Make targets**

In `Makefile`, add `LIBREOFFICE_USER` with the default `$(HOME)/Library/Application Support/LibreOffice/4/user`. Add these targets and put them in `.PHONY`:

- `libreoffice-macro`: makes `$(LIBREOFFICE_USER)/Scripts/python` and copies only `libreoffice/money_tracker_import.py` into it. The directory path has a space, so quote it.
- `test-libreoffice`: runs the unit tests.
- `e2e-libreoffice`: runs `libreoffice/e2e_test.sh`.

Add `test-libreoffice` to the `test` target.

- [ ] **Step 3: Add the unit tests to CI**

In `.github/workflows/ci.yml`, add a job `libreoffice` on `ubuntu-latest` with the same pinned `actions/checkout` as the other jobs and the step `make test-libreoffice`. CI does not run the headless LibreOffice test.

- [ ] **Step 4: Verify**

Run: `make test-libreoffice && make e2e-libreoffice && make libreoffice-macro LIBREOFFICE_USER="$(mktemp -d)"`
Expected: `OK` from both tests, and the copy ends without an error

### Task 6: Month helpers, income by name and the portfolio on a date

**Files:**
- Modify: `app/src/domain/period.ts`
- Modify: `app/src/data/queries.ts:86-152`
- Modify: `app/src/data/portfolio.ts:229-240`
- Test: `app/src/domain/period.test.ts`, `app/src/data/queries.test.ts`, `app/src/data/portfolio.test.ts`
- Type: frontend

- [ ] **Step 1: Write the failing tests**

- In `period.test.ts`: `calendarMonth("2028-02")` is `2028-02-01` to `2028-02-29`. `recentMonths("2026-01-15", 3)` is `2026-01`, `2025-12`, `2025-11`.
- In `queries.test.ts`: `incomeByName(october, today)` adds two incomes with the same name into one row, uses the category name for an income with an empty name, sorts the largest first, and leaves out expenses, transfers and other months. With `hide_future` on, it leaves out rows after `today`.
- In `portfolio.test.ts`: for the existing fixture, `loadPortfolioAt(db, "EUR", "2026-10-02")` gives ACME the quantity 10 and the close 100, because the sale is on 2026-10-12. For `2026-10-19`, `soldSymbols` contains `BETA`, and for `2026-10-02` it does not. A swap after the date does not change the quantities. `usdRate` on `2026-10-19` is 1 divided by 1.1 with the date `2026-10-10`, and it is null on a date before the first rate.

- [ ] **Step 2: Run the tests to verify that they fail**

Run: `npm --workspace app test -- period.test.ts queries.test.ts portfolio.test.ts`
Expected: FAIL because the four functions do not exist

- [ ] **Step 3: Implement**

- `period.ts`: add `calendarMonth(month)` and `recentMonths(date, count)` with the date helpers of the file.
- `queries.ts`: add `incomeByName(range, today)`, which returns `name` and `total`. Use the `visible` fragment as `categoryTotals` does. Export `nextDay`.
- `portfolio.ts`: add `loadPortfolioAt(db, appCurrency, date)`. It calls `loadRows` with the date, removes the trades and swaps after the date, and calls `buildPortfolio`. It returns `holdings`, `soldSymbols` (stocks and ETFs that have trades or swaps in these rows but no open holding) and `usdRate` (`value` as a fixed value and `date`, or null). Take the rate from the last close of the pair that `fxPair` finds for USD. The pair gives USD for one app unit, so `value` is `div(SCALE, close)`. Do not change `loadPortfolio`, because the portfolio screen uses it.

- [ ] **Step 4: Run the tests to verify that they pass**

Run: `npm --workspace app test -- period.test.ts queries.test.ts portfolio.test.ts`
Expected: PASS

### Task 7: Build the data file

**Files:**
- Create: `app/src/export/monthExport.ts`
- Test: `app/src/export/monthExport.test.ts`
- Type: frontend

- [ ] **Step 1: Write the failing tests**

Use `createTestDatabase`, `loadFixture` and `asyncDatabase` from `app/test/sqlite.ts`, as `app/src/data/portfolio.test.ts` does. Add these cases for `buildMonthExport(db, month, today)`:

- For a complete month, `as_of` is the last day. For the current month, it is `today`. `month_start_day` 15 does not change the result.
- Income, expenses and balances are decimal strings: 123456 minor units in EUR give `1234.56`, and a negative balance gives `-5.00`.
- The balance includes a transaction on `as_of` and leaves out one on the next day.
- An account with `exclude_from_carry_over` is not in `accounts`.
- A USD stock keeps its quote price with `price_currency` `USD`. A stock in a third currency has its price in the app currency. If the rate is missing, `price` and `price_date` are null.
- A coin in USD keeps its price. A coin in the app currency has its price in USD. A coin in a third currency has a null price.
- A stock without a close has a null price and is still in the list.
- `sold` has the symbol of a stock that was sold before `as_of`.
- Without a settings row, the function throws an error.

- [ ] **Step 2: Run the tests to verify that they fail**

Run: `npm --workspace app test -- monthExport.test.ts`
Expected: FAIL with "Cannot find module"

- [ ] **Step 3: Implement**

In `monthExport.ts`, export the type `MonthExport` with the fields from the "Data file" section, `buildMonthExport`, and `exportFileName(month)`.

Read `currency_code` from `user_settings`. Use `incomeByName`, `categoryTotals` with the type `expense`, and `carryOver(nextDay(asOf), null, asOf)`. Remove the accounts that `SELECT id FROM accounts WHERE exclude_from_carry_over = 1` returns. Use `loadPortfolioAt` for the portfolio. Convert minor units with `amountInputText` from `app/src/domain/money.ts` and the locale `en`, and fixed values with `fromFixed`.

- [ ] **Step 4: Run the tests to verify that they pass**

Run: `npm --workspace app test -- monthExport.test.ts`
Expected: PASS

### Task 8: Export button

**Files:**
- Create: `app/src/export/downloadJson.ts`, `app/src/export/downloadJson.web.ts`, `app/src/export/downloadJson.native.ts`
- Modify: `app/src/ui/screens/TransactionList.tsx` (`MenuKind`, `menuOptions`, `select`, `menuTitles`, `ExportButton`)
- Test: `app/src/ui/screens/TransactionList.test.tsx:141-154`
- Type: frontend

- [ ] **Step 1: Write the failing tests**

In `TransactionList.test.tsx`, mock `../../export/downloadJson`, and add `usePowerSync` to the `@powersync/react` mock so that it returns `asyncDatabase(mockDb)`. Set the system time of the fake timers to 2026-10-19.

Replace the test of the disabled button. The new tests assert:

- On the web, the Export button is enabled. A press opens a menu with the title `Export month` and 12 items. The first is `October 2026` and the last is `November 2025`.
- A press on `September 2026` calls `downloadJson` one time, with `money-tracker-2026-09.json` and an object with `month` `2026-09`.
- While a delete can still be undone, the export does not start, and an alert with the text `A delete is not finished. Try again in a few seconds.` shows.
- If `downloadJson` throws, an alert with the text `The export did not work. Try again.` shows.
- The phone layout still has no Export button.

- [ ] **Step 2: Run the tests to verify that they fail**

Run: `npm --workspace app test -- TransactionList.test.tsx`
Expected: FAIL, because the button is disabled

- [ ] **Step 3: Implement**

`downloadJson(fileName, data)` follows the three-file pattern of `app/src/auth/tokenStore.ts`. The web version makes a `Blob` with the type `application/json`, clicks a temporary link with the `download` attribute, and releases the object URL. The native version throws an error, because the button is only in the web layout.

In `TransactionList.tsx`, add `export` to `MenuKind`. Fill its options from `recentMonths(today(), 12)`, with labels from `Intl.DateTimeFormat` (long month, numeric year, UTC, the `locale` prop) and no selected item. Replace `ExportButton` with a `BarButton` with the label `Export`, as Sort and Filter use. On a selection, call `buildMonthExport` and `downloadJson`. On an error, show the `Banner` component above the list with the title `Export failed` and the text from the test, and remove it at the next export. Delete `ExportButton` and the styles that only it used.

- [ ] **Step 4: Run the app checks**

Run: `npm --workspace app test && npm --workspace app run lint && npm --workspace app run typecheck`
Expected: PASS, with no lint errors and no type errors

### Task 9: Browser test and docs

**Files:**
- Create: `e2e/web/export.spec.ts`
- Modify: `README.md`
- Type: both

- [ ] **Step 1: Write the browser test**

In `export.spec.ts`, use the helpers from `e2e/web/fixtures.ts`. Log in a new user, and add an income of 100 with the name `Pay day` and an expense of 12.50 in `Groceries`, both in the account `Wallet`. Open Transactions, press Export and select the first month. Read the file from the Playwright `download` event. Assert the file name of the current month, the income `Pay day` with `100.00`, the expense `Groceries` with `12.50`, and the `Wallet` balance `87.50`.

- [ ] **Step 2: Run it**

Run: `make e2e-stack-up && npm --workspace e2e run test:web -- export.spec.ts`
Expected: 1 passed

- [ ] **Step 3: Update the README**

Add `libreoffice/` to the table of repo parts. Add `make libreoffice-macro`, `make test-libreoffice` and `make e2e-libreoffice` to the command table. Add a section "Export a month to LibreOffice" with these points:

1. Run `make libreoffice-macro` one time, and again after each update of the macro.
2. In the web app, open Transactions, select Export and select the month.
3. Open the workbook. Select Tools > Macros > Run Macro, then My Macros > `money_tracker_import` > `import_month`, and select the file.
4. Check the colored cells and the report, then save.

Also describe the layout that the macro needs, with the table from this plan, and the `Mapping` tab with a made-up example. Say that the `-` name ignores an account, a stock or a coin.

- [ ] **Step 4: Run all tests**

Run: `make test`
Expected: PASS

### Task 10: Check with the real workbook

The user does this task together with the executor. Do not write real values into the repo, a commit message or a test.

- [ ] **Step 1: Prepare a copy**

Ask the user to correct the stock and coin totals in the last month tab that point to an empty rate cell and not to `G3`. Then copy the workbook to a directory outside the repo. Use only the copy in the next steps.

- [ ] **Step 2: Import a month that exists already**

Run `make libreoffice-macro`, export the last month of the workbook from the web app, and import it into the copy. Before the import, write down the totals `B11`, `E21`, `C57`, `C58`, `C59` and `C67`.

Expected: income, expenses, bank balances and stock quantities are equal to the old values, or the user can explain each difference. Prices and the USD rate can differ, because the user typed them on a different day or from a different source.

- [ ] **Step 3: Import a new month**

Export the next month and import it into the copy. Make sure that the wallet blocks, loans and liabilities are equal to the previous tab, that no cell shows `#REF!`, and that `General` has the new row.

- [ ] **Step 4: Fill the Mapping tab**

Use the report to add the missing names to the `Mapping` tab, and import the month again. The report must then list only the rows that the user types by hand.
