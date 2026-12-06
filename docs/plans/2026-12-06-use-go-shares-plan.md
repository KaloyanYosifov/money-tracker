# Use go-shares Implementation Plan

**Goal:** Replace the money-tracker copies of auth, invites, sync upload, secret sealing, client IP and the test database helper with the shared module `github.com/KaloyanYosifov/go-shares`, with no change in behavior.

**Architecture:** The api imports go-shares `v0.1.0`. money-tracker keeps only its own parts: the auth config values (`mt_refresh`, `money-tracker`, `Money Tracker`, the `mt-*` audiences), the hook that seeds the default data after an invite, the currency in the invite meta, the sync table registry, the money upload rules, the schema validator adapter and `existing.go`. One migration moves `invites.currency_code` into `invites.meta`. The current test suite, the web e2e suite and the cross-app suite are the gate: they must pass with no change to their assertions.

**Tech Stack:** Go 1.26, go-shares v0.1.0, pgx v5, goose v3, testcontainers-go, Docker BuildKit secrets.

---

## Context

- The go-shares plan is `docs/plans/2026-12-06-go-shares-v0.1-plan.md` in the go-shares repo. Do Tasks 1 to 6 of this plan with a local `go.work`, before go-shares tags `v0.1.0` (go-shares Task 10). Then do Task 7 with the tag.
- go-shares is a public repo. The Go builds and the Docker build fetch it like any other module, with no token.
- Users see no change: the same routes, cookie name, CSRF header value, TOTP issuer, JWT audiences, error codes and response shapes.
- Commit after each task.
- Known order problem: the Task 2 migration drops `invites.currency_code`, and the old users store reads that column until Task 4 replaces it. Between the Task 2 and Task 4 commits, `make test-api` fails in `internal/auth` and `internal/users`. The branch `feature/use-go-shares` already went through this, and the end state passes. For a new run, do Task 2 Step 3 (the migration) together with Task 4.
- Task 6 needs the api Docker image, and its build cannot read the local `go.work`. The build uses the go-shares version in `api/go.mod`, so push the go-shares commits before Task 6 and pin that commit.
- On this machine, the testcontainers tests need `DOCKER_HOST=unix://$HOME/.colima/default/docker.sock` and `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock` (Docker runs through Colima).

## File Structure

| File | Change |
|---|---|
| `api/go.mod`, `api/go.sum` | Require `github.com/KaloyanYosifov/go-shares v0.1.0` |
| `api/.gitignore` | Ignore `go.work` and `go.work.sum` |
| `api/internal/db/migrations/00014_invite_meta.sql` | Move `invites.currency_code` into `invites.meta` |
| `api/internal/auth/` | Delete all files except a new `config.go` with the money-tracker auth config |
| `api/internal/users/store.go`, `store_test.go` | Delete. `seed.go` and `seed_test.go` stay |
| `api/internal/users/hooks.go`, `hooks_test.go` | New: invite-confirmed hook and reset-meta hook |
| `api/internal/sync/tables.go` | Becomes the money registry for `syncupload` |
| `api/internal/sync/rules.go` | New: the money upload rules from the old `apply.go` |
| `api/internal/sync/apply.go` | A thin `ApplyOp` wrapper over `syncupload.ApplyOp` |
| `api/internal/sync/handler.go` | Uses `syncupload.NewUploadHandler` |
| `api/internal/testutil/pg.go` | Uses `pgtest.StartPostgres` with `db.Migrate` |
| `api/internal/httpserver/server.go`, `clientip.go` | Wire go-shares. Delete `clientip.go` and its test |
| `api/cmd/mtapi/admin.go` | Invite with meta, currency check moves here |
| `api/internal/prices/handlers.go` | Import `IPLimiter` and `UserID` from go-shares |

### Task 1: Add the dependency with a local copy

**Files:**
- Modify: `api/go.mod`, `api/.gitignore`
- Type: backend

- [ ] **Step 1: Point at the local copy**

Run: `go -C api work init . ../../../home/go-shares && go -C api get github.com/KaloyanYosifov/go-shares@main`
Expected: `api/go.work` exists and `api/go.mod` requires go-shares. If the relative path differs on your machine, use the path of your go-shares checkout. Do not commit `go.work`.

- [ ] **Step 2: Ignore the workspace files**

Add `go.work` and `go.work.sum` to `api/.gitignore`.

- [ ] **Step 3: Verify**

Run: `go -C api build ./...`
Expected: no output.

### Task 2: Move the invite currency into meta

**Files:**
- Create: `api/internal/db/migrations/00014_invite_meta.sql`
- Test: `api/internal/db/migrate_test.go` (add one test)
- Type: backend

- [ ] **Step 1: Write the failing test**

Add `TestInviteMetaMigration` in `api/internal/db/migrate_test.go`. Migrate to version 13 with goose, insert one invite with `currency_code = 'EUR'`, then migrate up. Assert that `invites.meta ->> 'currency'` is `EUR` for that row and that the column `currency_code` no longer exists. Copy the setup style of the tests that are already in that file.

- [ ] **Step 2: Run the test to see it fail**

Run: `go -C api test ./internal/db -run TestInviteMetaMigration`
Expected: FAIL, because the column `meta` does not exist.

- [ ] **Step 3: Write the migration**

In the Up part:
1. Add `meta jsonb NOT NULL DEFAULT '{}'` to `invites`.
2. Set `meta = jsonb_build_object('currency', currency_code)`.
3. Drop `currency_code`.

The Down part does the opposite and reads the currency back from `meta ->> 'currency'`.

Then compare the final shape of `users`, `invites`, `recovery_codes`, `refresh_tokens` and `deleted_records` with go-shares `sharesdb/migrations/00001_auth.sql`. If a column, index or check differs, add it to this migration, so that the go-shares SQL works on these tables.

- [ ] **Step 4: Run the test to see it pass**

Run: `go -C api test ./internal/db`
Expected: `ok`.

### Task 3: secretbox, client IP and the test database helper

**Files:**
- Delete: `api/internal/auth/secretbox.go`, `api/internal/auth/secretbox_test.go`, `api/internal/httpserver/clientip.go`, `api/internal/httpserver/clientip_test.go`
- Modify: every importer of `auth.Seal`, `auth.Open`, `auth.ErrSecretOpen` and `httpserver.ClientIP` (find them with the command in Step 1)
- Modify: `api/internal/testutil/pg.go`
- Type: backend

- [ ] **Step 1: Find the importers**

Run: `grep -rnE 'auth\.(Seal|Open|ErrSecretOpen)|ClientIP\(' api --include=*.go`
Expected: a list of call sites.

- [ ] **Step 2: Replace them**

Change each call to `secretbox.Seal`, `secretbox.Open`, `secretbox.ErrSecretOpen` and `httpx.ClientIP` from go-shares. Delete the four old files.

- [ ] **Step 3: Use pgtest**

`testutil.StartPostgres(t testing.TB) *pgxpool.Pool` keeps its signature. Its body calls `pgtest.StartPostgres(t, pgtest.Options{Migrate: db.Migrate})`. Keep any money-specific setup that the old file did after the migration.

- [ ] **Step 4: Run all api tests**

Run: `make test-api`
Expected: all packages `ok`.

### Task 4: auth and invites from go-shares

**Files:**
- Delete: `api/internal/auth/*.go` except the new `config.go`, `api/internal/users/store.go`, `api/internal/users/store_test.go`
- Create: `api/internal/auth/config.go`, `api/internal/users/hooks.go`, `api/internal/users/hooks_test.go`
- Modify: `api/internal/httpserver/server.go`, `api/cmd/mtapi/admin.go`, `api/internal/prices/handlers.go`, and the tests that import `auth` or `users` (`insights/run_test.go`, `prices/*_test.go`, `alerts/store_test.go`, `sync/*_test.go`)
- Type: backend

- [ ] **Step 1: Write the failing hook tests**

In `api/internal/users/hooks_test.go`, add:
- `TestSeedOnInviteConfirmed`: call `OnInviteConfirmed` in a transaction with an invite whose `Meta["currency"]` is `"EUR"`, and assert that the same rows exist as after `SeedDefaults(ctx, tx, userID, "EUR")` (user_settings with EUR, the default categories and accounts).
- `TestSeedOnInviteConfirmedNoCurrency`: an invite with no currency in its meta returns an error.
- `TestResetMetaPrefersSettings`: a user with user_settings currency `BGN` and a last invite with `EUR` gets `{"currency":"BGN"}`.
- `TestResetMetaFallsBackToInvite`: a user with no user_settings gets the currency of the last invite.

- [ ] **Step 2: Run the tests to see them fail**

Run: `go -C api test ./internal/users -run 'OnInvite|ResetMeta'`
Expected: FAIL with undefined names.

- [ ] **Step 3: Write the hooks and the config**

In `api/internal/users/hooks.go`:
- `OnInviteConfirmed(ctx, tx, userID string, inv users.Invite) error` reads `inv.Meta["currency"]`, returns an error if it is empty, and calls `SeedDefaults`. Here `users` is the go-shares package.
- `ResetMeta(ctx, tx, userID, email string)` runs the current COALESCE query (money-tracker `users/store.go:191-203`, settings first, then the last invite) against `invites.meta ->> 'currency'`, and returns `{"currency": value}`. It returns an error when no currency is found, the same as now.

In `api/internal/auth/config.go`, add `Config(issuer string) auth.Config` with `RefreshCookieName: "mt_refresh"`, `CSRFValue: "money-tracker"`, `TOTPIssuer: "Money Tracker"` and the audiences `mt-api`, `mt-powersync` and `mt-mfa`.

- [ ] **Step 4: Wire go-shares**

- In `httpserver/server.go`, build `auth.NewTokens(cfg.JWTPrivateKey, cfg.JWTIssuer, mtauth.Config(cfg.JWTIssuer).Audiences)` and `auth.NewHandlers(auth.Deps{..., Config: mtauth.Config(cfg.JWTIssuer), OnInviteConfirmed: mtusers.OnInviteConfirmed})` from go-shares.
- In `cmd/mtapi/admin.go`:
  - Move the ISO-4217 check from the old `CreateInvite` into the `invite` command, with the same error text.
  - Call `CreateInvite(ctx, email, role, map[string]string{"currency": code})`.
  - Set `Store.ResetMeta = mtusers.ResetMeta` before `ResetTOTP`.
- In `prices/handlers.go` and all tests, import `IPLimiter`, `UserID` and `RequireUser` from go-shares `auth`.
- Delete the old files.

- [ ] **Step 5: Run all api tests**

Run: `make test-api`
Expected: all packages `ok`, with no change to the assertions of the existing auth handler tests. If an old money-tracker auth test still exists in another package, it passes as it is.

### Task 5: sync upload from go-shares

**Files:**
- Modify: `api/internal/sync/tables.go`, `api/internal/sync/apply.go`, `api/internal/sync/handler.go`
- Create: `api/internal/sync/rules.go`, `api/internal/sync/validator.go`
- Test: `api/internal/sync/apply_test.go`, `apply_race_test.go`, `handler_test.go`, `tables_test.go` (keep them as they are)
- Type: backend

- [ ] **Step 1: Registry**

In `tables.go`, build `Registry() syncupload.Registry`. It has the 14 money tables with `syncupload.ColumnsOf(schema.X{})` and `syncupload.OwnerScope("user_id")`. Modes:
- `user_settings` and `insights`: `PatchOnly`.
- `insight_questions` and `advisor_runs`: `PutOnly`.

`KeepExistingOnPut` is true for the tables in the old keep-existing rule (old `apply.go:252-253`). Keep `TableNames`, `Columns`, `DropReadOnly` and `ErrUnknownTable` as thin wrappers, because the tests use them.

- [ ] **Step 2: Rules**

In `rules.go`, add the type `moneyRules`. It implements `syncupload.Rules` and holds the logic from the old `apply.go`, moved with no change:
- `Check`: `positiveFields`, the insights gate, `checkKind`, `checkInsightWrite`, `checkAdvisorRunWrite` and the category type check.
- `MapPgError`: `invalid_transfer` and `in_use`.

- [ ] **Step 3: Validator and apply**

In `validator.go`, wrap `schema.NewValidator()` as a `syncupload.Validator`. In `apply.go`, keep `ApplyOp(ctx, tx, userID string, op schema.UploadOp) (Result, error)`. It converts `op` into `syncupload.Op` and calls `syncupload.ApplyOp` with `Registry()`. Keep `Status`, `Applied`, `Ignored`, `Rejected` and `Result` as aliases of the go-shares types.

- [ ] **Step 4: Handler**

In `handler.go`, `NewUploadHandler(pool, logger)` returns `syncupload.NewUploadHandler(pool, logger, Registry(), syncupload.HandlerConfig{MinSchemaVersion: schema.MinSupportedSchemaVersion, ValidateUpload: <the validator's ValidateUpload>})`. `existing.go` does not change.

- [ ] **Step 5: Run the sync tests**

Run: `go -C api test ./internal/sync/...`
Expected: `ok`, with no change to any assertion in the existing sync tests.

### Task 6: Full gate against the local copy

**Files:** none
- Type: both

- [ ] **Step 1: API tests**

Run: `make test-api && make check-generated`
Expected: all packages `ok`, and no diff.

- [ ] **Step 2: Web e2e and cross-app**

Run: `make e2e-stack-up && make e2e-web && make e2e-cross; make e2e-stack-down`
Expected: all Playwright and cross-app tests pass. They cover login with TOTP, invite setup, refresh, upload and sync.

- [ ] **Step 3: Report to go-shares**

If any test failed because of go-shares, fix go-shares (its plan, Task 10) and repeat Steps 1 and 2.

### Task 7: Use the tag

**Files:**
- Modify: `api/go.mod`, `api/go.sum`
- Type: backend

- [ ] **Step 1: Use the tag**

Run: `rm -f api/go.work api/go.work.sum && go -C api get github.com/KaloyanYosifov/go-shares@v0.1.0 && go -C api mod tidy`
Expected: `api/go.mod` requires `github.com/KaloyanYosifov/go-shares v0.1.0` with no `replace`.

- [ ] **Step 2: Verify the build**

Run: `docker build -f deploy/docker/api.Dockerfile -t mt-api-check .`
Expected: the build succeeds.

- [ ] **Step 3: Final gate**

Run: `make test-api && make e2e-stack-up && make e2e-web; make e2e-stack-down`
Expected: all tests pass.
