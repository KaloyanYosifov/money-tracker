# Money Tracker

An offline-first money tracker for iPhone, iPad and the browser. The data syncs to a self-hosted backend.

## Parts of the repo

| Path | Contents |
|---|---|
| `app/` | Expo (React Native) app for iOS and the web |
| `api/` | Go API: checks the access tokens of the auth service, first-run setup, upload of changes to PostgreSQL, price and alert workers |
| `ai/` | Go AI gateway that calls the Claude Code CLI for AI Insights |
| `schema/` | JSON Schemas for the synced records, and the code generator for TypeScript and Go types |
| `sync/` | PowerSync sync rules |
| `e2e/` | End-to-end tests: Playwright (web), Maestro (iOS) and cross-app scenarios |
| `libreoffice/` | LibreOffice macro that imports a month export into a workbook, and its tests |
| `deploy/docker/` | Dockerfiles and the nginx config for the web image |
| `deploy/compose/` | Local stack: PostgreSQL, the auth service (`http://localhost:8089`), PowerSync, the API, the AI gateway (Claude token in `ai.env`, see `ai.env.example`), Toxiproxy and the web app (`http://localhost:8088`). The API is on `http://localhost:18082` and PowerSync on `http://localhost:18081` |
| `docs/` | Plans and operations notes |

## Commands

| Command | What it does |
|---|---|
| `make setup` | Runs `scripts/setup-macos.sh`: installs Java 17 and Maestro with Homebrew, and builds AXe from source into Homebrew (macOS only) |
| `make generate` | Generates `app/src/generated/schema.ts` and `api/internal/schema/types_gen.go` from `schema/` |
| `make check-generated` | Runs `make generate`, then fails if the generated files differ from the committed files |
| `make test-api` | Runs the Go tests (`go -C api test ./...`) |
| `make test-app` | Runs the app tests (`npm --workspace app test`) |
| `make test-libreoffice` | Runs the unit tests of the LibreOffice macro with `python3` |
| `make test` | Runs `test-api`, `test-app` and `test-libreoffice` |
| `make e2e-libreoffice` | Runs the macro on a made-up workbook in a headless LibreOffice with a temporary profile. Set `SOFFICE` if LibreOffice is not in `/Applications` |
| `make libreoffice-macro` | Copies the macro into your LibreOffice profile. Set `LIBREOFFICE_USER` for a different profile |
| `make stack-up` | Builds and starts the local stack with Docker Compose, and waits until it is healthy |
| `DISABLE_TOTP=true make stack-up` | Starts the local stack with no TOTP step at login and invite setup in the auth service (`http://localhost:8089`). Only for manual tests: the e2e suites need TOTP, and the auth service refuses the flag unless `AUTH_ISSUER` is a localhost URL |
| `make stack-up-no-otp` | Runs the stack with `DISABLE_TOTP=true`, then runs `scripts/seed-dev-user.sh`. The script creates the admin user `dev@example.com` with the password `devpassword` if that user does not exist |
| `make stack-down` | Stops the local stack and deletes its volumes |
| `make invite EMAIL=<email>` | Runs `/auth-server admin invite --email <email>` in the `auth` container of the local stack and prints the invite URL |
| `make ios-device` | Builds a Release of the iOS app and installs it on an iPhone that is connected by USB. It asks which device to use, or set `IOS_DEVICE=<name or UDID>`. The app uses the production URLs from `app/eas.json`. To change them, set `IOS_API_URL`, `IOS_POWERSYNC_URL` and `IOS_AUTH_ISSUER`. One time setup: turn on Developer Mode on the iPhone, and select your team in Xcode under Signing & Capabilities of the MoneyTracker target |
| `make e2e-stack-up` | Starts the e2e stack: a second Compose project (`money-tracker-e2e`) with its own database, on its own ports (API 28080, PowerSync 28081, web 28088). The e2e suites use only this stack and delete its data before they run, so the dev data stays |
| `make e2e-stack-down` | Stops the e2e stack and deletes its volumes |
| `make e2e-web` | Runs the Playwright web suite (`npm --workspace e2e run test:web`) against the e2e stack |
| `make e2e-ios` | Runs the Maestro iOS suite against the e2e stack, on the `IOS_PHONE_SIMULATOR` (default "iPhone 17e") and `IOS_TABLET_SIMULATOR` (default "iPad (A16)") simulators, so the dev simulators keep their dev build |
| `make e2e-cross` | Runs the cross-app scenarios (web and iOS) against the e2e stack |
| `make import` or `node scripts/import-spending-tracker.ts [<backup>]` | Imports a Spending Tracker backup (its SQLite file) through the API. It asks for the backup path if you do not give it (`make import BACKUP=<path>`). For the login it opens the browser on the auth host and gets the redirect on `http://127.0.0.1:18765/callback`; if the browser does not open, open the URL that it prints. It shows the mapping and a summary, then asks to import, edit the mapping or stop. Edit opens `mapping.json` in `$EDITOR` and shows the new summary. A later run uses the saved `mapping.json`; delete it to get a new proposal. A second import updates the same rows and creates no duplicates. Options: `--api <url>` (default `http://localhost:18082`), `--auth <url>` (the auth issuer, default `http://localhost:8089`) and `--mapping <path>` |

The npm scripts `npm run generate` and `npm run check-generated` do the same as the `make` targets.

## Export a month to LibreOffice

The macro makes a new month tab from a copy of the previous month tab, and fills in the data of the app. The rows that the app does not know stay as they are.

1. Run `make libreoffice-macro`. Do this again after each update of the macro.
2. Open the web app in a wide browser window. On Transactions, select Export and then the month. The browser downloads `money-tracker-YYYY-MM.json`.
3. Open the workbook in LibreOffice. Select Tools > Macros > Run Macro, then My Macros > `money_tracker_import` > `import_month`, and select the file.
4. Read the report, check the yellow cells, and save the workbook.

### How the import works

1. The macro checks the file and the layout of the workbook. If there is a problem, it shows a message and stops before it changes anything.
2. It copies the latest earlier month tab and links the copy to that month. If the month tab exists already, the macro updates it.
3. It replaces all income and expense rows, and writes the account balances, the stocks, the USD rate and the typed coin prices.
4. It adds a row for the month to `General` if the row is missing.
5. It shows a report: names with no match, new and sold stocks, old or missing prices, and rows to add by hand. The cells with a price or rate to check are yellow.

The app does not know the coin quantities in your wallets or your loans. These cells keep the values of the copied month, so update them by hand.

The macro does not save the workbook. To cancel an import, close the workbook and do not save it.

### Workbook layout

The macro supports only EUR as the app currency. The month tabs must have the name `YYYY-MM` and this layout:

| Block | Position |
|---|---|
| Income | names `A4:A10`, amounts `B4:B10`, label `Total` in `A11` |
| Expenses | names `D4:D20`, amounts `E4:E20`, label `Total` in `D21` |
| USD rate | label in `G2` (starts with `1 dollar`), value in `G3` |
| Stocks | headers `Name` in `J2` and `Price per share` in `M2`. Rows 3 to 30: name `J`, quantity `K`, total `L`, price `M` |
| Coins | each `Name` in row 2 with `Price per token` three columns to the right. The macro changes only typed prices |
| Bank accounts | label `Bank Accounts` in `A46`, names `A47:A53`, balances `C47:C53`, label `Bank assets` in `A57` |
| Links to the previous month | `C70`, `D70`, `C71`, `D71`, `C74`, `D74` |

The `General` tab gets one row for each month: the month in `A`, the total (`C67` of the month tab) in `B`, and the changes in `C` and `D`.

If a name in the app is different from the name in the workbook, add a tab `Mapping`. The type is `account`, `stock` or `coin`. The tab name `-` ignores the name.

| Type | App name | Tab name |
|---|---|---|
| coin | XYZ-USD | Example coin |
| account | Old savings | - |

## Requirements

- Node.js 24 (LTS) and npm
- Go 1.25 or newer
- Docker with Compose, for the local stack and the e2e tests
- Xcode and a development build (`npx expo run:ios`) for iOS. Expo Go does not work.
- Java 17, the Maestro CLI and AXe, for the iOS e2e tests. On macOS, run `make setup` to install them with Homebrew.

## Binaries

The iOS build, the simulator and the iOS e2e tests need these binaries on the Mac:

- `xcrun`
- `axe`
- `make`
- `npm`
- `maestro`
