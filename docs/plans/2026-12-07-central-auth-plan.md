# Central Auth Implementation Plan

**Goal:** money-tracker uses the central auth service at `https://auth.kyosifov.com` for login, TOTP, invites and sessions, and keeps no users, passwords or tokens of its own.

**Architecture:** The app logs in with OIDC (authorization code with PKCE, client ID `money-tracker`). The api and PowerSync check the access tokens against the central JWKS: the api with `authverify` from the auth repo, PowerSync with its `jwks_uri`. A new `/api/setup` endpoint creates the default data of a user who has none, with a currency that the user picks in the app. The cutover is one way: the auth service imports the money-tracker users with the same UUIDs, and every device logs in again.

**Tech Stack:** Go 1.26, `github.com/KaloyanYosifov/auth` (`authverify`, `syncupload`, `pgtest`), pgx v5, goose v3, Expo 58 with `expo-auth-session` and `expo-web-browser`, Playwright, Maestro, Docker Compose.

---

## Open questions

1. The e2e helpers make users with `auth-server admin invite --email <e>` and the invite pages of the auth service. This plan assumes that the command prints an invite URL on one line, and that the auth pages use the labels "Email", "Password", "Repeat password", "6-digit code" and "I saved these codes", as the app screens do today. If the auth plan uses other labels or flags, use those in Task 13.
2. This plan assumes the image name `kyosifov/auth-server` and a clients file in YAML for the local stack (Task 8). If the auth plan uses another image name or clients file format, use those.

## Context

- Do this plan after the auth repo plan (`docs/plans/2026-12-07-central-auth-plan.md` in the auth repo) has a pushed commit with `authverify`, `syncdb` and the `auth-server admin import-money-tracker` command. The home-infrastructure plan changes the Kubernetes manifests and secrets. This plan changes only this repo.
- Access tokens from the auth service have `iss` = `https://auth.kyosifov.com`, `sub` = the user UUID and an `email` claim. Their `aud` is `["mt-api", "mt-powersync"]`. These are the audience values that `api/internal/auth/config.go` uses today, so PowerSync keeps `audience: ["mt-powersync"]`.
- The auth service follows the zitadel/oidc v3 default paths: `/.well-known/openid-configuration`, `/keys`, `/authorize`, `/oauth/token` and `/end_session`. The app reads the paths from the discovery document and does not hard-code them.
- `sharesdb` no longer exists in the auth repo. `syncdb` creates `deleted_records`, but money-tracker created that table in its own migration `00002_auth.sql`. money-tracker keeps its own migration and does not call `syncdb.Migrate`.
- The money-tracker data tables have no foreign key to `users`. Only `recovery_codes` and `refresh_tokens` reference `users` (`api/internal/db/migrations/00002_auth.sql:27,35`). The app tables keep `user_id`, and after the import that value is the central `sub`.
- The AI gateway in `ai/` does not check user tokens. It only classifies Claude CLI auth errors (`ai/internal/gateway/claude.go:17`). It needs no change.
- The Sessions screen (`app/sessions.tsx`) lists the refresh token families of `/api/auth/sessions`. The central design has no session list for apps, so this plan removes the screen.
- `expo-auth-session` and `expo-web-browser` have native code, and the app has no `expo-updates`. The iOS app needs a new EAS build through TestFlight before the cutover.
- Tasks 1 to 14 go in one release. Task 15 is a second release, one week after the cutover.
- Commit after each task.
- On this machine, the testcontainers tests need `DOCKER_HOST=unix://$HOME/.colima/default/docker.sock` and `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock`.

## File Structure

| File | Change |
|---|---|
| `api/go.mod`, `api/go.sum` | Require `github.com/KaloyanYosifov/auth`, drop `github.com/KaloyanYosifov/go-shares` |
| `api/internal/config/config.go`, `config_test.go` | Replace the JWT, TOTP, cookie, `PUBLIC_URL` and proxy settings with `AUTH_ISSUER` and `AUTH_JWKS_URL` |
| `api/internal/testutil/tokens.go`, `tokens_test.go` | New: a test JWKS server and a token signer |
| `api/internal/httpserver/server.go`, `server_test.go` | Use `authverify`, drop the auth handlers, add the setup routes |
| `api/internal/auth/config.go` | Delete |
| `api/internal/prices/handlers.go`, `handlers_test.go` | Read the user from `authverify.UserID` |
| `api/internal/sync/existing.go`, `handler.go`, `existing_test.go`, `handler_test.go` | Read the user from `authverify.UserID` |
| `api/internal/users/setup.go`, `setup_test.go` | New: `GET /api/setup` and `POST /api/setup` |
| `api/internal/users/hooks.go`, `hooks_test.go` | Delete |
| `api/cmd/mtapi/admin.go` | Delete |
| `api/cmd/mtapi/main.go` | Build the verifier, drop the `admin` command and the `DISABLE_TOTP` warning |
| `api/internal/db/migrations/00015_drop_local_auth.sql` | New in Task 15: drop the local auth tables |
| `deploy/compose/*` | Add the auth service, remove the local auth settings |
| `deploy/docker/web-nginx.conf.template`, `web.Dockerfile` | Add `AUTH_ISSUER` to the CSP and to `/config.json` |
| `app/package.json`, `app/app.json`, `app/eas.json` | Add the OIDC packages and `EXPO_PUBLIC_AUTH_ISSUER` |
| `app/src/config.ts` | Add `getAuthIssuer` |
| `app/src/auth/oidc.ts`, `oidc.test.ts` | New: discovery, code exchange, refresh and end-session |
| `app/src/auth/api.ts`, `api.test.ts` | Delete |
| `app/src/auth/AuthProvider.tsx`, `AuthProvider.test.tsx`, `tokenStore*.ts` | Use `oidc.ts`, web token in memory, silent login |
| `app/app/(auth)/*`, `app/app/auth/callback.tsx` | One login screen and the web callback |
| `app/src/ui/auth/LoginForms.tsx` | Replace the forms with a "Log in" button |
| `app/app/sessions.tsx`, `app/src/data/session.ts`, `app/src/ui/screens/Settings.tsx` | Remove the Sessions screen and its API |
| `app/app/setup.tsx`, `app/src/data/setup.ts`, `setup.test.ts` | New: currency setup on first run |
| `e2e/support/*`, `e2e/web/*`, `e2e/ios/run.ts`, `e2e/cross/run.ts`, `app/e2e/maestro/login.yaml` | Log in through the auth page |
| `docs/operations.md` | Cutover runbook, user management moves to the auth service |
| `README.md`, `Makefile` | Local stack changes |

### Task 1: Move to the auth module

**Files:**
- Modify: `api/go.mod`, `api/go.sum`, every `.go` file under `api/` that imports `github.com/KaloyanYosifov/go-shares/...`
- Type: backend

- [ ] **Step 1: Point at the local copy**

Run: `go -C api work init . ../../../home/auth`
Expected: `api/go.work` exists. If your auth checkout is in a different place, use that path. `api/.gitignore` already ignores `go.work` and `go.work.sum`. Do not commit them.

- [ ] **Step 2: Change the imports**

In each `.go` file under `api/`, change the import prefix `github.com/KaloyanYosifov/go-shares/` to `github.com/KaloyanYosifov/auth/`. The files are `api/cmd/mtapi/admin.go`, `api/internal/auth/config.go`, `api/internal/httpserver/server.go`, `api/internal/prices/handlers.go`, `api/internal/prices/handlers_test.go`, `api/internal/sync/apply.go`, `api/internal/sync/existing.go`, `api/internal/sync/existing_test.go`, `api/internal/sync/handler.go`, `api/internal/sync/handler_test.go`, `api/internal/sync/rules.go`, `api/internal/sync/tables.go`, `api/internal/testutil/pg.go`, `api/internal/users/hooks.go` and `api/internal/users/hooks_test.go`.

- [ ] **Step 3: Require the module**

Run: `go -C api get github.com/KaloyanYosifov/auth@main && go -C api mod tidy`
Expected: `api/go.mod` requires `github.com/KaloyanYosifov/auth` and no longer requires `github.com/KaloyanYosifov/go-shares`.

- [ ] **Step 4: Verify**

Run: `go -C api build ./... && go -C api vet ./...`
Expected: no output. If a package of the old module (for example `auth.NewIPLimiter` or the `users` store) moved in the auth repo, use its new import path. Tasks 4 to 6 delete most of these uses.

### Task 2: Config for the central issuer

**Files:**
- Modify: `api/internal/config/config.go`
- Test: `api/internal/config/config_test.go`
- Type: backend

- [ ] **Step 1: Write the failing tests**

In `api/internal/config/config_test.go`, change the test env of the existing tests: remove `JWT_ISSUER`, `JWT_PRIVATE_KEY_PEM`, `TOTP_ENC_KEY`, `COOKIE_SECURE`, `DISABLE_TOTP`, `PUBLIC_URL` and `TRUSTED_PROXY_CIDRS`, and add `AUTH_ISSUER=https://auth.example.com` and `AUTH_JWKS_URL=http://auth:8080/keys`. Delete the tests of the removed variables. Add these tests:
- `TestLoadAuthIssuer`: with both values set, `cfg.AuthIssuer` is `https://auth.example.com` and `cfg.AuthJWKSURL` is `http://auth:8080/keys`.
- `TestLoadAuthRequired`: with both values empty, `Load` returns an error whose text contains `AUTH_ISSUER is required` and `AUTH_JWKS_URL is required`.
- `TestLoadAuthURLsAbsolute`: `AUTH_ISSUER=auth.example.com` (no scheme) gives an error that contains `AUTH_ISSUER: must be an absolute URL`. The same check applies to `AUTH_JWKS_URL`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `go -C api test ./internal/config/`
Expected: FAIL, `cfg.AuthIssuer undefined`.

- [ ] **Step 3: Implement**

In `api/internal/config/config.go`, remove the fields `PublicURL`, `JWTPrivateKey`, `JWTIssuer`, `TOTPEncKey`, `CookieSecure`, `TrustedProxyCIDRs` and `TOTPDisabled`, their parsing, and the helpers `parseEd25519PEM` and `isLocalhostURL`. Add `AuthIssuer` and `AuthJWKSURL`, both required, both checked with the same absolute-URL check that `PRICES_SOURCE_URL` uses. Remove the imports that become unused.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `go -C api test ./internal/config/`
Expected: PASS. The other packages do not build yet. Task 4 fixes them.

### Task 3: Test token helper

**Files:**
- Create: `api/internal/testutil/tokens.go`
- Test: `api/internal/testutil/tokens_test.go`
- Modify: `api/go.mod` (`github.com/golang-jwt/jwt/v5` becomes a direct requirement)
- Type: backend

- [ ] **Step 1: Write the failing test**

In `api/internal/testutil/tokens_test.go`, add `TestIssuerTokenPasses`: call `NewIssuer(t)`, sign a token with `iss.Token("6f1c9a5e-0000-4000-8000-000000000001", "a@example.test", "mt-api")`, wrap a handler that writes `authverify.UserID(r.Context())` in `iss.Verifier.RequireUser`, send a request with `Authorization: Bearer <token>` through `httptest`, and assert status 200 and the body equals the user ID. Add `TestIssuerOtherAudienceFails`: the same with audience `tg-api` gives status 401.

- [ ] **Step 2: Run the test to verify it fails**

Run: `go -C api test ./internal/testutil/ -run TestIssuer`
Expected: FAIL, `undefined: NewIssuer`.

- [ ] **Step 3: Implement**

In `api/internal/testutil/tokens.go`, add `type Issuer struct { Verifier *authverify.Verifier; ... }` and `NewIssuer(t testing.TB) *Issuer`. It makes an Ed25519 key, starts an `httptest.Server` that serves the public key as a JWKS on `/keys` (`kty` OKP, `crv` Ed25519, `alg` EdDSA, a `kid`), and builds the verifier with `authverify.New(authverify.Config{Issuer: "https://auth.example.com", JWKSURL: srv.URL + "/keys", Audience: "mt-api"})`. `t.Cleanup` closes the server. `(*Issuer).Token(userID, email, audience string) string` signs an EdDSA JWT with `iss`, `sub`, `email`, `aud`, `iat`, a 10-minute `exp` and the `kid` header. It calls `t.Fatal` on a signing error.

- [ ] **Step 4: Run the test to verify it passes**

Run: `go -C api test ./internal/testutil/ -run TestIssuer`
Expected: PASS.

### Task 4: Check central tokens in the api

**Files:**
- Modify: `api/internal/httpserver/server.go`, `api/cmd/mtapi/main.go`, `api/internal/prices/handlers.go`, `api/internal/sync/existing.go`, `api/internal/sync/handler.go`
- Delete: `api/internal/auth/config.go`
- Test: `api/internal/httpserver/server_test.go`, `api/internal/prices/handlers_test.go`, `api/internal/sync/existing_test.go`, `api/internal/sync/handler_test.go`
- Type: backend

- [ ] **Step 1: Change the tests**

In `api/internal/prices/handlers_test.go`, `api/internal/sync/existing_test.go` and `api/internal/sync/handler_test.go`, replace the setup with `auth.NewTokens`, `auth.NewHandlers` and `mtauth.Config` by `testutil.NewIssuer(t)`. Wrap the handlers in `iss.Verifier.RequireUser` and make the tokens with `iss.Token(userID, email, "mt-api")`. Keep every existing assertion. In `api/internal/httpserver/server_test.go`, add `TestAuthRoutesGone`: `POST /api/auth/login` returns 404. Add `TestUploadNeedsCentralToken`: `POST /api/sync/upload` with no token returns 401, and with a token from `testutil.NewIssuer` for audience `mt-api` it does not return 401. Pass the verifier from the issuer to `httpserver.New`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `go -C api test ./internal/httpserver/ ./internal/prices/ ./internal/sync/`
Expected: FAIL, because `httpserver.New` has no verifier parameter.

- [ ] **Step 3: Implement**

1. Change `httpserver.New` to `New(cfg *config.Config, logger *slog.Logger, pool *pgxpool.Pool, verifier *authverify.Verifier) *http.Server`. Remove `auth.NewHandlers`, `authHandlers.Register` and the `httpx` and `mtauth` imports. Wrap the four routes in `verifier.RequireUser` in place of `authHandlers.RequireUser`. Keep `auth.NewIPLimiter` for the instrument routes.
2. In `api/internal/prices/handlers.go` and `api/internal/sync/existing.go`, read the user with `authverify.UserID(r.Context())`. Update the doc comments that name `auth.Handlers.RequireUser` to name `authverify.Verifier.RequireUser`. Do the same for the comment in `api/internal/sync/handler.go`.
3. In `api/cmd/mtapi/main.go` `serve`, build the verifier with `authverify.New(authverify.Config{Issuer: cfg.AuthIssuer, JWKSURL: cfg.AuthJWKSURL, Audience: "mt-api"})`, return its error, and pass it to `httpserver.New`. Remove the `DISABLE_TOTP` warning.
4. Delete `api/internal/auth/config.go`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `go -C api test ./internal/httpserver/ ./internal/prices/ ./internal/sync/`
Expected: PASS.

### Task 5: Setup endpoint for new users

**Files:**
- Create: `api/internal/users/setup.go`
- Test: `api/internal/users/setup_test.go`
- Delete: `api/internal/users/hooks.go`, `api/internal/users/hooks_test.go`
- Modify: `api/internal/httpserver/server.go`
- Type: backend

- [ ] **Step 1: Write the failing tests**

In `api/internal/users/setup_test.go`, use `testutil.StartPostgres` and `testutil.NewIssuer`, and wrap `NewSetupHandler(pool, logger)` in `iss.Verifier.RequireUser`. Add:
- `TestSetupNeededForNewUser`: `GET /api/setup` for a user with no `user_settings` row returns 200 and `{"needs_setup":true}`.
- `TestSetupCreatesDefaults`: `POST /api/setup` with `{"currency":"EUR"}` returns 204. The user then has one `user_settings` row with `currency_code = 'EUR'`, 14 categories and 2 accounts. A later `GET /api/setup` returns `{"needs_setup":false}`.
- `TestSetupTwiceKeepsFirst`: a second `POST` with `{"currency":"USD"}` returns 204, and `currency_code` stays `EUR` and the category count stays 14.
- `TestSetupRejectsBadCurrency`: `{"currency":"eur"}` and `{"currency":"EURO"}` return 400 with `{"error":"invalid_currency"}`, and no row exists.
- `TestSetupExistingUser`: for a user who already has settings from `SeedDefaults`, `GET` returns `{"needs_setup":false}`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `go -C api test ./internal/users/ -run TestSetup`
Expected: FAIL, `undefined: NewSetupHandler`.

- [ ] **Step 3: Implement**

In `api/internal/users/setup.go`, add `NewSetupHandler(pool *pgxpool.Pool, logger *slog.Logger) http.Handler`. It serves `GET` and `POST` on one path and reads the user with `authverify.UserID`. `GET` checks for a `user_settings` row of the user. `POST` reads a JSON body with at most 1 KiB, checks the currency with the regex `^[A-Z]{3}$` (move `currencyCode` from `hooks.go`), and calls `SeedDefaults` in one transaction. `SeedDefaults` already does nothing when settings exist. On a database error, log it with the user ID and return 500 `{"error":"server"}`. Delete `hooks.go` and `hooks_test.go`. In `server.go`, register `mux.Handle("/api/setup", verifier.RequireUser(users.NewSetupHandler(pool, logger)))`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `go -C api test ./internal/users/ ./internal/httpserver/`
Expected: PASS.

### Task 6: Remove the admin command

**Files:**
- Delete: `api/cmd/mtapi/admin.go`
- Modify: `api/cmd/mtapi/main.go`
- Type: backend

- [ ] **Step 1: Remove the command**

Delete `api/cmd/mtapi/admin.go`. In `api/cmd/mtapi/main.go`, remove the `admin` case and change `usage` to `usage: mtapi <serve|migrate|insights>`.

- [ ] **Step 2: Verify**

Run: `go -C api vet ./... && go -C api test ./...`
Expected: PASS. Then run `go -C api mod tidy` and check that `api/go.mod` no longer lists packages that only the deleted code used.

### Task 7: Web image settings

**Files:**
- Modify: `deploy/docker/web-nginx.conf.template`, `deploy/docker/web.Dockerfile`
- Type: frontend

- [ ] **Step 1: Add AUTH_ISSUER**

In `deploy/docker/web-nginx.conf.template`, add `${AUTH_ISSUER}` to `connect-src` of the Content-Security-Policy, because the web app posts to the token endpoint of the auth host. Change the `/config.json` answer to `{"powersyncUrl":"${POWERSYNC_URL}","authIssuer":"${AUTH_ISSUER}"}`. Update the comment on line 1 that lists the filled variables. In `deploy/docker/web.Dockerfile`, add `AUTH_ISSUER=""` to the `ENV` block next to `POWERSYNC_URL`.

- [ ] **Step 2: Verify**

Run: `docker build -f deploy/docker/web.Dockerfile -t mt-web-check . && docker run --rm -e AUTH_ISSUER=http://localhost:8089 -e API_UPSTREAM=http://x -e POWERSYNC_URL=http://y -e POWERSYNC_WS_URL=ws://y mt-web-check nginx -T | grep -c localhost:8089`
Expected: `2` (the CSP line and the `config.json` line).

### Task 8: Local stack with the auth service

**Files:**
- Modify: `deploy/compose/docker-compose.yml`, `deploy/compose/docker-compose.e2e.yml`, `deploy/compose/dev.env.example`, `deploy/compose/postgres-init.sql`, `Makefile`, `README.md`
- Create: `deploy/compose/auth.env`, `deploy/compose/auth-clients.yaml`
- Type: backend

- [ ] **Step 1: Database for the auth service**

In `deploy/compose/postgres-init.sql`, add a role `auth` with a dev password and a database `auth` owned by it. The auth service has its own database in the same dev Postgres container.

- [ ] **Step 2: Clients file**

Create `deploy/compose/auth-clients.yaml` with one client: ID `money-tracker`, public, PKCE required, access token audiences `mt-api` and `mt-powersync`. Redirect URIs: `http://localhost:8081/auth/callback` (Expo web dev server), `http://localhost:8088/auth/callback` (dev stack), `http://localhost:28088/auth/callback` (e2e stack) and `moneytracker://auth/callback` (iOS). Post-logout redirect URIs: the same hosts with the path `/login`, and `moneytracker://login`.

- [ ] **Step 3: Auth services**

In `deploy/compose/docker-compose.yml`, add `auth-migrate` (one-shot `migrate` command) and `auth` (the `serve` command), both with image `${AUTH_SERVER_IMAGE:-kyosifov/auth-server:latest}`, `env_file: auth.env`, and the clients file mounted read-only. `auth` publishes port `8089:8080`. Create `deploy/compose/auth.env` with the dev-only header comment of `dev.env.example`, the `DATABASE_URL` of the `auth` database, the issuer `http://localhost:8089`, a dev signing key, a dev TOTP key and `DISABLE_TOTP=${DISABLE_TOTP:-false}`. Use the variable names of the auth plan.

- [ ] **Step 4: api and PowerSync**

In `deploy/compose/dev.env.example`, remove `PUBLIC_URL`, `JWT_ISSUER`, `COOKIE_SECURE`, `JWT_PRIVATE_KEY_PEM`, `TOTP_ENC_KEY` and `TRUSTED_PROXY_CIDRS` with their comments. Add `AUTH_ISSUER=http://localhost:8089` and `AUTH_JWKS_URL=http://auth:8080/keys`. In `docker-compose.yml`, remove `DISABLE_TOTP` from `api`, add `depends_on: auth` to `api` and `powersync`, set `PS_JWKS_URI: http://auth:8080/keys`, and add `AUTH_ISSUER: http://localhost:8089` to `web`. In `docker-compose.e2e.yml`, move `DISABLE_TOTP: "false"` from `api` to `auth`, set the issuer of `auth` to `http://localhost:28089` and publish `28089:8080`, and set `AUTH_ISSUER` of `api` and `web` to `http://localhost:28089`. `deploy/compose/powersync.yaml` keeps `audience: ["mt-powersync"]`.

- [ ] **Step 5: Makefile and README**

In `Makefile`, change `stack-up-no-otp` so that it passes `DISABLE_TOTP=true` to the `auth` service. Remove the `invite` target, or change it to run `/auth-server admin invite --email $(EMAIL)` in the `auth` container. In `README.md`, update the `DISABLE_TOTP` row and the `invite` row to match.

- [ ] **Step 6: Verify**

Run: `make stack-up && curl -s http://localhost:8089/.well-known/openid-configuration | grep -c '"issuer":"http://localhost:8089"' && curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8088/api/auth/login -X POST`
Expected: `1`, then `404`.

### Task 9: OIDC client in the app

**Files:**
- Modify: `app/package.json`, `app/app.json`, `app/eas.json`, `app/src/config.ts`
- Create: `app/src/auth/oidc.ts`, `app/src/auth/oidc.test.ts`
- Delete: `app/src/auth/api.ts`, `app/src/auth/api.test.ts`
- Type: frontend

- [ ] **Step 1: Add the packages**

Run: `npm --workspace app exec expo install expo-auth-session expo-web-browser`
Expected: both packages in `app/package.json`. Add `expo-web-browser` to `plugins` in `app/app.json`. In `app/eas.json`, add `EXPO_PUBLIC_AUTH_ISSUER=https://auth.kyosifov.com` to the `production` env.

- [ ] **Step 2: Issuer config**

In `app/src/config.ts`, add `getAuthIssuer(): Promise<string>`. A build-time `process.env.EXPO_PUBLIC_AUTH_ISSUER` wins. Without it, the web reads `authIssuer` from `/config.json`. Share the one `/config.json` fetch with `getPowerSyncUrl`, with the same retry on failure.

- [ ] **Step 3: Write the failing tests**

In `app/src/auth/oidc.test.ts`, mock `fetch` and test `createOidcClient({ issuer, clientId: "money-tracker", redirectUri, fetch })`:
- `discovery` fetches `<issuer>/.well-known/openid-configuration` once and caches it.
- `authorizeUrl({ codeChallenge, state, prompt })` returns the discovered `authorization_endpoint` with `response_type=code`, `client_id=money-tracker`, the `redirect_uri`, `scope=openid email offline_access`, `code_challenge_method=S256`, the challenge and the state. With `prompt: "none"`, the URL has `prompt=none`.
- `exchangeCode(code, verifier)` posts `application/x-www-form-urlencoded` to `token_endpoint` with `grant_type=authorization_code`, the code, the `code_verifier`, the `client_id` and the `redirect_uri`. It returns `{ ok: true, value: { access_token, refresh_token, expires_in, user_id } }`, and `user_id` is the `sub` of the access token payload.
- `refresh(token)` posts `grant_type=refresh_token`. A 400 with `{"error":"invalid_grant"}` returns `{ ok: false, error: "session_revoked" }`. A 500 returns `server`. A `fetch` that throws returns `network`.
- `endSessionUrl(postLogoutRedirectUri)` returns the discovered `end_session_endpoint` with `client_id` and `post_logout_redirect_uri`.

- [ ] **Step 4: Run the tests to verify they fail**

Run: `npm --workspace app test -- src/auth/oidc.test.ts`
Expected: FAIL, cannot find module `./oidc`.

- [ ] **Step 5: Implement**

Create `app/src/auth/oidc.ts` with `createOidcClient` and the result type `AuthResult<T>` and the error codes `session_revoked`, `network` and `server`. Decode the `sub` from the JWT payload with base64url. Do not check the signature in the app, because the api and PowerSync check it. Export `TokenResponse` as `{ access_token, refresh_token, expires_in, user_id }`. Delete `app/src/auth/api.ts` and `app/src/auth/api.test.ts`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm --workspace app test -- src/auth/oidc.test.ts`
Expected: PASS.

### Task 10: AuthProvider with OIDC

**Files:**
- Modify: `app/src/auth/AuthProvider.tsx`, `app/src/auth/tokenStore.ts`, `app/src/auth/tokenStore.web.ts`, `app/src/auth/tokenStore.native.ts`
- Test: `app/src/auth/AuthProvider.test.tsx`
- Type: frontend

- [ ] **Step 1: Change the tests**

In `app/src/auth/AuthProvider.test.tsx`, replace the `AuthApi` fake with a fake of the OIDC client of Task 9. Keep the existing tests for access token reuse, the refresh margin, a parallel refresh that runs once, and the offline start with a last user ID. Change and add these:
- A refresh that returns `session_revoked` calls `onSessionRevoked`, clears the refresh token and the last user ID, and ends in `signedOut`.
- `signIn(tokens)` with a new `user_id` calls `onUserChange` before the state is `signedIn`.
- `signOut()` clears the tokens and the last user ID, ends in `signedOut`, and calls the `endSession` prop with the end-session URL.
- On the web, a start with no token in memory, a last user ID and `navigator.onLine` true calls the `silentLogin` prop once.
- On the web, the same start with `navigator.onLine` false does not call `silentLogin` and ends in `signedIn` with the last user ID.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm --workspace app test -- src/auth/AuthProvider.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

1. `tokenStore.web.ts` keeps the refresh token in a module variable. It is lost on reload. `tokenStore.ts` documents this in place of the cookie text. `tokenStore.native.ts` does not change.
2. In `AuthProvider.tsx`, use the OIDC client for `refresh`. Remove `sessionId` from the state and from `AuthContextValue`. Remove `acrossTabs` and the Web Lock, because each tab now has its own refresh token. Map `session_revoked` to the current revoke path. Keep `refresh_invalid` for a native start with no stored token. Add the props `silentLogin` and `endSession`. On the web, at start with no token in memory, a last user ID and `navigator.onLine`, call `silentLogin`, which sends the window to the authorize URL with `prompt=none`. `signOut` clears the local state first, then calls `endSession`. On native, `endSession` opens the end-session URL with `WebBrowser.openAuthSessionAsync`, so the auth-host cookie goes too.
3. Remove every use of `sessionId` that the compiler reports, except in the files of Task 11.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm --workspace app test -- src/auth/ && npm --workspace app run typecheck`
Expected: PASS. The typecheck can fail only in the files of Task 11.

### Task 11: Login screen, callback and Sessions removal

**Files:**
- Modify: `app/app/(auth)/login.tsx`, `app/app/_layout.tsx`, `app/app/index.tsx`, `app/src/ui/auth/LoginForms.tsx`, `app/src/ui/screens/Settings.tsx`, `app/src/data/session.ts`
- Create: `app/app/auth/callback.tsx`
- Delete: `app/app/(auth)/login-totp.tsx`, `app/app/(auth)/invite.tsx`, `app/app/sessions.tsx`
- Test: `app/app/(auth)/auth.test.tsx`, `app/app/settings.test.tsx`, `app/src/ui/screens/Settings.test.tsx`, `app/src/data/session.test.ts`
- Type: frontend

- [ ] **Step 1: Change the tests**

In `app/app/(auth)/auth.test.tsx`, replace the login, TOTP and invite tests with:
- The login screen shows one button "Log in". A press calls `promptAsync` of the mocked `useAuthRequest` with `preferEphemeralSession` from the config (false by default).
- When `promptAsync` returns `{ type: "success", params: { code } }`, the screen calls `exchangeCode` with the code and the request's code verifier, then `signIn`.
- When `promptAsync` returns `cancel`, the screen shows no error and stays.
- When the exchange fails with `network`, the screen shows "No connection. Try again."
- The web callback route with `?code=...&state=...` exchanges the code and goes to `/`. With `?error=login_required`, it goes to `/login` and the state becomes `reauthRequired`.
In the Settings tests and `session.test.ts`, delete the tests of the Sessions screen and of `createSessionsApi`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm --workspace app test -- app/ src/ui/ src/data/session.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

1. `app/app/(auth)/login.tsx` renders the "Log in" button. It uses `useAuthRequest` of `expo-auth-session` with `usePKCE: true`, the client ID `money-tracker`, the scopes `openid`, `email` and `offline_access`, and the redirect URI from `makeRedirectUri({ scheme: "moneytracker", path: "auth/callback" })`. Pass `preferEphemeralSession` from `process.env.EXPO_PUBLIC_AUTH_EPHEMERAL === "1"`. The e2e build sets it, because Maestro cannot tap the iOS "wants to use ... to Sign In" system alert, and the ephemeral session has no alert.
2. `app/app/auth/callback.tsx` is the web redirect target. It reads `code`, `state` and `error` from the URL and does the exchange or the redirect of Step 1.
3. `ReauthLogin` in `app/src/ui/auth/LoginForms.tsx` becomes a "Log in again" button with the same flow. Delete `LoginForm` and the other form components that only the deleted screens use.
4. Delete `login-totp.tsx`, `invite.tsx` and `sessions.tsx`. Remove `SessionsScreen` and its row link from `Settings.tsx`, and `createSessionsApi` from `session.ts`. Remove the routes of the deleted screens from `_layout.tsx`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm --workspace app test && npm --workspace app run typecheck && npm --workspace app run lint`
Expected: PASS.

### Task 12: Currency setup on first run

**Files:**
- Create: `app/app/setup.tsx`, `app/src/data/setup.ts`, `app/src/data/setup.test.ts`
- Modify: `app/app/_layout.tsx`
- Type: frontend

- [ ] **Step 1: Write the failing tests**

In `app/src/data/setup.test.ts`, test `createSetupApi({ getAccessToken, fetch })`: `needsSetup()` calls `GET /api/setup` with the bearer token and returns the `needs_setup` value. `setCurrency("EUR")` posts `{"currency":"EUR"}` and returns `{ ok: true }` on 204 and `{ ok: false, error: "invalid_currency" }` on 400. Add a screen test in the same style as `app/app/settings.test.tsx`: the setup screen accepts only three letters, makes them upper case, disables "Continue" until the code matches `^[A-Z]{3}$`, and goes to `/spending` after a good save.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm --workspace app test -- src/data/setup.test.ts app/`
Expected: FAIL.

- [ ] **Step 3: Implement**

Create `app/src/data/setup.ts` and `app/app/setup.tsx` with a text field "Currency (ISO code, for example EUR)" and a "Continue" button. In `AuthGate` in `app/app/_layout.tsx`, after the state becomes `signedIn` and the device is online, call `needsSetup()` once per user. If it is true, replace the route with `/setup`. If the call fails, do nothing, and try again at the next `signedIn` change.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm --workspace app test && npm --workspace app run typecheck`
Expected: PASS.

### Task 13: End-to-end tests through the auth page

**Files:**
- Modify: `e2e/support/users.ts`, `e2e/support/db.ts`, `e2e/support/stack.ts`, `e2e/web/fixtures.ts`, `e2e/web/login.spec.ts`, `e2e/web/isolation.spec.ts`, `e2e/ios/run.ts`, `e2e/cross/run.ts`, `app/e2e/maestro/login.yaml`
- Type: both

- [ ] **Step 1: Users through the auth service**

In `e2e/support/stack.ts`, add `AUTH_URL` (default `http://localhost:28089`) and an `authPsql` helper that runs psql on the `auth` database. In `e2e/support/users.ts`, `createInvite` runs `/auth-server admin invite --email <e>` in the `auth` container. `createUser` opens the invite URL in a headless Chromium page, sets the password, reads the TOTP secret from the page, types a fresh code, saves the recovery codes and confirms. It then calls `POST /api/setup` with `options.currency ?? "EUR"` and a token from `tokenFor`, so the user has the default data as today. Add `tokenFor(user)`: it runs the code flow with PKCE in a headless page against `AUTH_URL`, stops at the `http://localhost:28088/auth/callback` redirect, and exchanges the code. In `e2e/support/db.ts`, `userIdByEmail` reads the `auth` database.

- [ ] **Step 2: Web suite**

In `e2e/web/fixtures.ts`, `logIn` goes to `/login`, clicks "Log in", fills "Email" and "Password" on the auth page, fills "6-digit code", and waits for the app. Remove the wait for `/api/auth/login/totp`. In `e2e/web/login.spec.ts`, replace the invite test with one test for a new user: the login ends on the setup screen, and "EUR" plus "Continue" ends on the spending page. Keep the TOTP, wrong-password and logout tests and point them at the auth page. In `e2e/web/isolation.spec.ts`, get the token of user B from `tokenFor`.

- [ ] **Step 3: iOS and cross suites**

Build the e2e app with `EXPO_PUBLIC_AUTH_EPHEMERAL=1`, `EXPO_PUBLIC_AUTH_ISSUER=http://localhost:28089` and the matching redirect URI. In `app/e2e/maestro/login.yaml`, tap "Log in", then fill the auth page fields in the web view. `e2e/ios/run.ts` and `e2e/cross/run.ts` keep their `maestroLoginEnv` calls.

- [ ] **Step 4: Verify**

Run: `make e2e-stack-up && make e2e-web`
Expected: all tests pass.

Run: `make e2e-ios && make e2e-cross`
Expected: all tests pass. This needs the Mac runner.

A cross-app SSO test (log in to money-tracker, then open todo-grande with no login page) needs both stacks. It does not belong to this repo's e2e suite.

### Task 14: Operations runbook

**Files:**
- Modify: `docs/operations.md`
- Type: backend

- [ ] **Step 1: User management**

In `docs/operations.md`, replace "Manage users" with a short section that points to the user commands of the auth service runbook (`auth-server admin invite`, `reset-totp`, `revoke-sessions` in the `auth` namespace). A new user then opens money-tracker once and picks a currency. In "Secrets", remove "Rotate the JWT key" and "TOTP_ENC_KEY" and point to the auth runbook. In "Release", add that a release with new native packages needs the EAS build and TestFlight step before the server deploy.

- [ ] **Step 2: Cutover section**

Add a section "Move to central auth (one time)" with these numbered steps:
1. Release the iOS build with the OIDC login through TestFlight, and install it on each device. Do not open it before step 7. Until then it cannot log in.
2. Take a database dump as in "Restore from a dump", and keep it.
3. Scale `money-tracker-api` to 0.
4. In the `auth` namespace, run `/auth-server admin import-money-tracker --from-dsn <money-tracker dsn>`. It copies `users` with the same UUIDs, `totp_secret_enc` and `recovery_codes`. It does not copy refresh tokens or open invites.
5. Move `TOTP_ENC_KEY` from the `money-tracker-api` Secret to the auth Secret with `scripts/sops-edit.sh`, before the auth service reads any imported TOTP secret.
6. Deploy the new api image and the new PowerSync `jwks_uri` with the home-infrastructure change.
7. Check that `SELECT count(*) FROM users` is the same in both databases. Log in once with TOTP on the web and once on iOS.
8. Every device logs in again. Old builds get 401 and stay signed out.

Rollback: restore the dump of step 2, and deploy the previous image tags. Changes in the auth service after the cutover are lost for money-tracker.

- [ ] **Step 3: Verify**

Run: `grep -n "mtapi admin\|JWT_PRIVATE_KEY_PEM\|DISABLE_TOTP" docs/operations.md README.md`
Expected: no output.

### Task 15: Drop the local auth tables (second release, one week after the cutover)

**Files:**
- Create: `api/internal/db/migrations/00015_drop_local_auth.sql`
- Test: `api/internal/db/migrate_test.go`
- Modify: `api/internal/insights/run_test.go`, `api/internal/prices/store_test.go`, `api/internal/alerts/store_test.go`, `api/internal/users/seed_test.go`, `api/internal/sync/apply_test.go`, `api/internal/sync/existing_test.go`
- Type: backend

- [ ] **Step 1: Write the failing test**

In `api/internal/db/migrate_test.go`, add `TestDropLocalAuth`: after `Migrate`, the tables `users`, `invites`, `recovery_codes` and `refresh_tokens` do not exist, and `deleted_records` exists. Change the invite meta test near line 269 so that it migrates only up to version 14 before its checks, because version 15 drops `invites`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `go -C api test ./internal/db/ -run 'TestDropLocalAuth|TestInviteMeta'`
Expected: FAIL, `users` still exists.

- [ ] **Step 3: Implement**

Create `00015_drop_local_auth.sql`. Up drops `refresh_tokens`, `recovery_codes`, `invites` and `users`, in this order. Down creates the four tables again, empty, with the columns of `00002_auth.sql` and the `meta` column of `00014_invite_meta.sql`. Remove the `INSERT INTO users` setup lines from the test files in the file list. No data table has a foreign key to `users`, so the tests need no other change.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `go -C api test ./...`
Expected: PASS.
