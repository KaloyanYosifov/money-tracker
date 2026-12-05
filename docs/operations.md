# Operations

This runbook is for the production deployment in the `money-tracker` namespace of the home cluster. The manifests are in `home-infrastructure/k8s/money-tracker/`. Run the `./deploy.sh` and `scripts/` commands from the root of `home-infrastructure`.

## Manage users

The `mtapi admin` commands run in the API container. They use the `DATABASE_URL` and `PUBLIC_URL` of the pod.

### Invite a user

```sh
kubectl -n money-tracker exec deploy/money-tracker-api -c api -- \
  /mtapi admin invite --email <email> --currency EUR
```

The command prints an invite URL. Send the URL to the user. The user opens it, sets a password and TOTP, and saves the recovery codes. To make an admin user, add `--role admin`.

### Reset TOTP

Use this when a user loses the authenticator app and the recovery codes.

```sh
kubectl -n money-tracker exec deploy/money-tracker-api -c api -- \
  /mtapi admin reset-totp --email <email>
```

The command removes the TOTP secret, revokes all sessions of the user and prints a new invite URL. The revocation deletes the local data on each device of the user, as in [Revoke sessions](#revoke-sessions). Send the URL to the user. The user sets up TOTP again through it.

### Revoke sessions

Use this when a user loses a device.

```sh
kubectl -n money-tracker exec deploy/money-tracker-api -c api -- \
  /mtapi admin revoke-sessions --email <email>
```

All devices of the user must log in again. Access tokens that the API issued before the revocation stay valid for up to 10 minutes.

When a device next connects to the API, the app deletes its local database and shows the login screen. Changes on the device that did not sync are lost. A device that stays offline keeps its data until it connects. On iOS the database is encrypted with SQLCipher. On the web it is not encrypted. If the device is not safe, also change the password of the user with `reset-totp`.

## Secrets

The secrets are in `k8s/money-tracker/secrets/money-tracker-secrets.yaml`, encrypted with SOPS. To change a value, run:

```sh
scripts/sops-edit.sh k8s/money-tracker/secrets/money-tracker-secrets.yaml
```

Keep a copy of `JWT_PRIVATE_KEY_PEM`, `TOTP_ENC_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` in the password manager. Update the copy each time you change a value.

### Rotate the JWT key

1. Make a new key:

   ```sh
   openssl genpkey -algorithm ed25519
   ```

2. Open the secrets file with `scripts/sops-edit.sh`. Replace `JWT_PRIVATE_KEY_PEM` in the Secret `money-tracker-api` with the new key.
3. Apply the secret:

   ```sh
   ./deploy.sh money-tracker upgrade
   ```

4. Restart the API, then PowerSync, so that PowerSync reads the new JWKS:

   ```sh
   kubectl -n money-tracker rollout restart deploy/money-tracker-api
   kubectl -n money-tracker rollout status deploy/money-tracker-api
   kubectl -n money-tracker rollout restart deploy/money-tracker-powersync
   kubectl -n money-tracker rollout status deploy/money-tracker-powersync
   ```

5. Run `/mtapi admin revoke-sessions --email <email>` for each user. All users then log in again. Each device deletes its local data, so ask the users to let their devices sync first.
6. Update the copy in the password manager.

### TOTP_ENC_KEY

Do not rotate `TOTP_ENC_KEY` without a re-encryption step. The API encrypts the TOTP secret of each user with this key. With a different key, no user can log in.

There is no re-encryption command. If the key leaks, do these steps:

1. Replace `TOTP_ENC_KEY` with the output of `openssl rand -base64 32`. Apply the secret and restart the API.
2. Run `/mtapi admin reset-totp --email <email>` for each user.
3. Send each user the new invite URL. The user sets up TOTP again.
4. Update the copy in the password manager.

### Rotate the Claude token

The gateway `money-tracker-ai` uses a Claude OAuth token. The token is valid for one year. The alert `ClaudeTokenExpiresSoon` starts 20 days before the expiry date.

1. On a Mac, run `claude setup-token`. The command prints a new token that is valid for one year.
2. Open the secrets file with `scripts/sops-edit.sh k8s/money-tracker/secrets/money-tracker-secrets.yaml`. Put the token in `CLAUDE_CODE_OAUTH_TOKEN` in the Secret `money-tracker-api`.
3. Apply the secret and restart the gateway:

   ```sh
   ./deploy.sh money-tracker upgrade
   kubectl -n money-tracker rollout restart deploy/money-tracker-ai
   kubectl -n money-tracker rollout status deploy/money-tracker-ai
   ```

4. In `k8s/prometheus/alerts.yaml`, change the expiry in `ClaudeTokenExpiresSoon` to the new date, one year after today. Get the Unix seconds with `date -u -d <YYYY-MM-DD> +%s`. Then deploy prometheus:

   ```sh
   ./deploy.sh prometheus upgrade
   ```

5. Put a copy of the token in the password manager.

## Backups

The CronJob `money-tracker-pg-dump` runs each night at 01:30. It writes `/dumps/money-YYYY-MM-DD.dump` (`pg_dump --format=custom`) to the PVC `money-tracker-dumps`. The Longhorn job `daily-backup` copies all volumes to S3 at 02:00 and keeps 14 backups. On the 1st of each month at 04:00, the CronJob `money-tracker-restore-check` restores the newest dump into a test database.

### Restore from a dump

Do not do these steps at 01:30. The PVC `money-tracker-dumps` attaches to one pod at a time, and the dump CronJob uses it then.

1. Stop the API and PowerSync:

   ```sh
   kubectl -n money-tracker scale deploy/money-tracker-api deploy/money-tracker-powersync --replicas=0
   ```

2. Start a restore pod. The network policy lets pods with the label `app: money-tracker-backup` connect to PostgreSQL.

   ```sh
   kubectl -n money-tracker apply -f - <<'YAML'
   apiVersion: v1
   kind: Pod
   metadata:
     name: money-tracker-restore
     namespace: money-tracker
     labels:
       app: money-tracker-backup
   spec:
     restartPolicy: Never
     securityContext:
       runAsNonRoot: true
       runAsUser: 26
       runAsGroup: 26
       fsGroup: 26
     containers:
       - name: restore
         image: ghcr.io/cloudnative-pg/postgresql:17
         command: ["sleep", "3600"]
         env:
           - name: PGHOST
             value: money-tracker-db-rw
           - name: PGUSER
             valueFrom:
               secretKeyRef:
                 name: money-tracker-db-app
                 key: username
           - name: PGPASSWORD
             valueFrom:
               secretKeyRef:
                 name: money-tracker-db-app
                 key: password
         volumeMounts:
           - name: dumps
             mountPath: /dumps
     volumes:
       - name: dumps
         persistentVolumeClaim:
           claimName: money-tracker-dumps
   YAML
   kubectl -n money-tracker wait --for=condition=Ready pod/money-tracker-restore
   ```

3. Find the dump to restore:

   ```sh
   kubectl -n money-tracker exec money-tracker-restore -- ls -l /dumps
   ```

4. Restore the dump into `money`:

   ```sh
   kubectl -n money-tracker exec money-tracker-restore -- \
     pg_restore --clean --if-exists --no-owner --exit-on-error --dbname money /dumps/money-<date>.dump
   ```

5. Remove the PowerSync state, so that PowerSync replicates all data again. Drop the replication slot of PowerSync, then make the storage database again:

   ```sh
   kubectl -n money-tracker exec money-tracker-db-1 -c postgres -- psql -c \
     "SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name LIKE 'powersync%'"
   kubectl -n money-tracker exec money-tracker-db-1 -c postgres -- psql -c "DROP DATABASE powersync_storage WITH (FORCE)"
   kubectl -n money-tracker exec money-tracker-db-1 -c postgres -- psql -c "CREATE DATABASE powersync_storage OWNER powersync_storage"
   ```

6. Delete the restore pod:

   ```sh
   kubectl -n money-tracker delete pod money-tracker-restore
   ```

7. Start the API and PowerSync:

   ```sh
   kubectl -n money-tracker scale deploy/money-tracker-api deploy/money-tracker-powersync --replicas=1
   ```

8. On each device, open Settings and tap "Reset local data". A device loses the changes that it did not upload before the reset.

### Restore from a Longhorn backup

Use this when the PVC `money-tracker-dumps` is lost or has no good dump. The Longhorn backups are encrypted. Longhorn needs the key in the secret `longhorn-crypto` to restore them.

1. Find the Longhorn volume of the PVC:

   ```sh
   kubectl -n money-tracker get pvc money-tracker-dumps -o jsonpath='{.spec.volumeName}'
   ```

   If the PVC does not exist, find the volume in the Longhorn UI under Backup. The backup labels show the PVC name.

2. In the Longhorn UI, open Backup and select the volume. Select the backup with the date that you need, then click Restore.
3. Set the name to `money-tracker-dumps-restore`. Make sure that Encrypted is on. Click OK and wait until the volume is Detached and Healthy.
4. Open Volume, select `money-tracker-dumps-restore` and click Create PV/PVC. Set the namespace to `money-tracker` and the PVC name to `money-tracker-dumps-restore`.
5. Do the steps in "Restore from a dump". In step 2, change `claimName` to `money-tracker-dumps-restore`.
6. Delete the PVC:

   ```sh
   kubectl -n money-tracker delete pvc money-tracker-dumps-restore
   ```

   Then delete the volume `money-tracker-dumps-restore` in the Longhorn UI.

If the database volume is lost, run `./deploy.sh money-tracker install` to make a new empty cluster. The migrate init container fails until the CNPG operator makes the role `powersync_repl`, and then it runs. When the API is Running, restore a dump as above.

## Self-hosted Mac runner for the iOS e2e tests

The workflow `.github/workflows/ios-e2e.yml` runs only on a manual dispatch. It runs on a Mac with the runner labels `self-hosted`, `macOS` and `money-tracker`.

### Requirements

Install these on the Mac before you register the runner:

- Xcode, from the App Store. Open it once and accept the licence.
- An iOS simulator runtime, from Xcode > Settings > Components. The tests use the first available iPhone and iPad simulators. To select others, set `IOS_PHONE_SIMULATOR` and `IOS_TABLET_SIMULATOR` to the simulator names in the runner environment.
- Docker Desktop. Start it, and set it to start when you log in.
- Maestro, with `curl -fsSL "https://get.maestro.mobile.dev" | bash`. Maestro needs Java 17 or newer.
- Node LTS (Node 24), with npm.

Make sure that `docker`, `maestro`, `node`, `npm`, `make` and `xcrun` are on the `PATH` of the runner. The runner reads the `PATH` from the `.path` file in its folder when you install it.

### Register the runner

1. On GitHub, open the repository and go to Settings > Actions > Runners > New self-hosted runner.
2. Select macOS and the architecture of your Mac (ARM64 for Apple silicon).
3. Run the download commands that GitHub shows, in a new folder, for example `~/actions-runner`.
4. Run the configure command that GitHub shows, and add the label:

   ```sh
   ./config.sh --url https://github.com/<owner>/money-tracker --token <token> --labels money-tracker
   ```

   The runner gets the labels `self-hosted` and `macOS` automatically.
5. Install the runner as a service, so that it starts when you log in:

   ```sh
   ./svc.sh install
   ./svc.sh start
   ```

   Keep the user logged in. The iOS simulator and Docker Desktop need a user session.
6. On the Actions tab, select "iOS e2e" and click "Run workflow". Make sure that the run passes.

If a run fails, download the `maestro-artifacts` artifact from the run. It has the Maestro screenshots and logs from `~/.maestro/tests/`.

## Release

The workflow `.github/workflows/release.yml` starts when you push a tag that starts with `v`. It builds `kyosifov/money-tracker-api`, `kyosifov/money-tracker-powersync`, `kyosifov/money-tracker-web` and `kyosifov/money-tracker-ai` for `linux/amd64` and `linux/arm64`, and pushes them to Docker Hub. The image tag is the git tag. The workflow needs the repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`.

Do the steps in this order:

1. Tag the release and push the tag:

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```

2. Wait until the "Release" workflow passes. Make sure that the four images with the new tag are on Docker Hub.
3. In `home-infrastructure`, change the image tags in `k8s/money-tracker/api.yaml`, `k8s/money-tracker/powersync.yaml`, `k8s/money-tracker/web.yaml`, `k8s/money-tracker/ai.yaml` and `k8s/money-tracker/insights-cronjob.yaml` to the new tag.
4. From the root of `home-infrastructure`, run:

   ```sh
   ./deploy.sh money-tracker upgrade
   ```

5. Build the iOS app and install it through TestFlight. This step needs an Apple Developer account and an Expo account. Install EAS CLI with `npm install -g eas-cli`, then log in with `eas login`. From the `app` folder, run:

   ```sh
   eas build --platform ios --profile production
   eas submit --platform ios --latest
   ```

   When the build is on TestFlight, install it on the iPhone or iPad from the TestFlight app.

Migrations run only up. An older image tag does not undo them. Do not roll back a release with migration `00009_insight_source` to an older tag. The older `mtapi` saves `insight_memory` with `ON CONFLICT (user_id)`, which fails on the new primary key, and it mixes the portfolio cards with the spending cards. To undo the migration, restore a backup from before the upgrade. See [Backups](#backups).

The `production` profile in `app/eas.json` sets `EXPO_PUBLIC_API_URL=https://money.kyosifov.com` and `EXPO_PUBLIC_POWERSYNC_URL=https://money-sync.kyosifov.com`. The `development` profile builds for the iOS simulator. The `preview` profile builds for internal distribution to registered devices.

### AI Insights job

The CronJob `money-tracker-insights` runs each day at 06:00. It writes the AI Insights cards for each user who turned on AI Insights. It sends the data of the user to the gateway `money-tracker-ai`, and the gateway calls Claude. If a run fails, the alert `InsightsJobFailed` sends a Signal message. If the Claude token is not valid, the run fails and you get the same alert. Before the token expires, `ClaudeTokenExpiresSoon` sends a Signal message. See [Rotate the Claude token](#rotate-the-claude-token).

On Mondays, the same job also writes the portfolio cards. It does this for each user who turned on AI Insights and has at least one trade on or before the day of the run.

To start a run manually:

```sh
kubectl -n money-tracker create job --from=cronjob/money-tracker-insights money-tracker-insights-manual
```

Delete the job `money-tracker-insights-manual` when it is complete. A second job with the same name cannot start while the first one exists.

To write only the portfolio cards, on any day:

```sh
kubectl -n money-tracker exec deploy/money-tracker-api -c api -- \
  /mtapi insights run --portfolio
```

The command runs in the foreground and takes up to 5 minutes for each user. Each user is written in its own transaction. If the command stops, the users that are done keep their cards. Run the command again to do all users.

## Edge proxy

The API trusts `X-Real-IP` from the addresses in `TRUSTED_PROXY_CIDRS`. The web nginx sends this header to the API without a change. The login rate limit uses it to find the client.

The edge proxy in front of the web pod must set `X-Real-IP` to the real client address and remove the value that the client sent. If a client can send its own `X-Real-IP`, it can avoid the login rate limit. If the edge proxy sets the address of a proxy pod instead, all clients share one limit.

Public traffic comes through the Cloudflare Tunnel (cloudflared pods) to NGINX Gateway Fabric. NGF sets `X-Real-IP` to `$remote_addr`. The `rewriteClientIP` setting in `k8s/nginx-gateway-fabric/values.yaml` of home-infrastructure makes `$remote_addr` the client address from the `X-Forwarded-For` that Cloudflare sets. It trusts the pod CIDR, so the router must not forward ports 80 and 443 to the nodes.

## Prices

The price worker runs in `mtapi serve`. It fetches the daily closes and the latest price of each instrument and FX pair from Yahoo Finance, at most once an hour for each instrument. These settings control it:

| Variable | Default | Use |
|---|---|---|
| `PRICES_ENABLED` | `true` | Starts the worker. |
| `PRICES_SOURCE_URL` | `https://query1.finance.yahoo.com` | The base URL of the Yahoo endpoints. |
| `PRICES_INTERVAL` | `5m` | The time between two passes of the worker. |
| `PRICES_FAKE` | `false` | Uses fixed prices and makes no network calls. Only for the e2e stack. |

The API pod needs outbound HTTPS to `query1.finance.yahoo.com`. If you add an egress rule to the namespace, allow this host.

Yahoo has no official API. If its endpoints change, the app shows "Price from ..." on all holdings, and the API log has `price fetch failed`. To fix it, write a new adapter behind the `PriceSource` interface in `api/internal/prices`.

The Yahoo client checks each answer against a contract: valid JSON with the types that the app reads, `meta.symbol` and `meta.currency` in a chart, one close for each timestamp, at least one price, and `symbol` and `quoteType` in each search quote. Other fields can change. If an answer breaks the contract, the API logs `yahoo response breaks the contract` at error level and does not use the answer. A search quote without `symbol` or `quoteType` is a break too, but the API drops only that quote and returns the other matches. `GET /metrics` on the API port counts each Yahoo request in `mtapi_yahoo_requests_total{endpoint,result}`. The `YahooContractBroken` alert in home-infrastructure fires when the `contract_broken` count goes up.

After 5 failures in a row, the worker tries an instrument only once a day. To fetch an instrument again at the next pass, reset its state:

```sh
kubectl -n money-tracker exec money-tracker-db-1 -c postgres -- psql -d money -c \
  "UPDATE instruments SET last_attempt_at = NULL, failed_at = NULL, fail_count = 0 WHERE symbol = '<symbol>'"
```

## Rule alerts

When a saved price breaks a plan rule of a user, the API sends a push through [ntfy](https://ntfy.sh). The price worker in `mtapi serve` runs the rule check after each saved price. These settings control the sender:

| Variable | Default | Use |
|---|---|---|
| `NTFY_URL` | `https://ntfy.sh` | The base URL of the ntfy server. It must start with `http://` or `https://`. |
| `NTFY_TOKEN` | empty | An access token for the ntfy server. When it is set, the API sends it as `Authorization: Bearer`. |

Each user who turns on "Rule alerts" in Settings has a random topic in `user_settings.alert_topic`. The user subscribes to this topic in the ntfy app. A null topic means that alerts are off. On ntfy.sh, a person who knows a topic can read its messages. For this reason, the push text has only the rule and the symbol, and never an amount, a quantity or a weight.

The API sends one alert for each breach. The same rule and subject alert again only after the breach clears. The server-only table `rule_alerts` keeps this state. A failed send writes no state, so the next check tries again.

To change to a self-hosted ntfy server:

1. Set `NTFY_URL` in `k8s/money-tracker/api.yaml` of home-infrastructure to the URL of the server.
2. If the server needs authentication, make a token on the server and put it in the `money-tracker-api` secret as `NTFY_TOKEN`. Add an `NTFY_TOKEN` env entry with a `secretKeyRef` to this key to the `serve` container.
3. Apply the manifest and restart `deploy/money-tracker-api`.
4. Tell each user to add the new server in the ntfy app and to subscribe to the same topic there.

`GET /metrics` on the API port counts each send in `mtapi_alerts_sent_total{result}`, with the results `ok` and `failed`. The `MoneyTrackerAlertSendFailing` alert in home-infrastructure fires when a send failed in the last hour. Then a user did not get a push for a broken rule. To find the reason, read the `rule alert send failed` lines in the logs:

```sh
kubectl -n money-tracker logs deploy/money-tracker-api -c api | grep 'rule alert send failed'
```

The usual reasons are that the ntfy server is down, rate-limits the API, or does not accept the token.

## AI advisor

The AI advisor writes the cards of source `advisor`: trades inside the user's plan, target and rule changes, and lessons from closed trades. Each run is a row in `advisor_runs`. A run is added in two ways:

- "Run now" on the AI Insights page inserts a pending row. The row syncs to the server.
- On Mondays, the CronJob `money-tracker-insights` inserts a pending row for each user who turned on AI Insights and has a trade on or before the day of the run. A user who has a pending row gets no second one.

A user has one pending row at most. The worker runs the advisor for a user at most once in 6 hours. A pending row that starts less than 6 hours after the user's last done run fails with "You can run the advisor once every 6 hours." A failed run does not start a wait. A row that stays pending for more than 24 hours fails with "AI is not available now. Try again later."

The worker runs in `mtapi serve` when `AI_BASE_URL` is set. Every 5 seconds, it locks one due row (`FOR UPDATE SKIP LOCKED`), so two API pods do not process the same run. For each run, it makes two gateway calls:

1. `portfolio_news` gets only the symbols and kinds of the user's holdings. This is the only task with WebSearch on. WebFetch is off. If this call fails, the run continues with no news.
2. `portfolio_advice` gets the holdings, the plan, the closed trades and the news. Its tools are off.

The API checks each card before it writes it. A trade card must pass the plan engine with the rules that are in the database. A card with an unknown id, a target change that does not add up to 100, or a number that is not in the data is dropped. The new cards replace the open `advisor` cards. If the advice call fails, the worker tries again after 1 minute and after 5 minutes. After the third failure, the row is `failed` with "AI is not available now. Try again later."

To insert the Monday runs manually, on any day:

```sh
kubectl -n money-tracker exec deploy/money-tracker-api -c api -- \
  /mtapi insights run --advisor
```

This command needs only the database. The worker processes the rows after that.

`GET /metrics` on the API port counts the finished runs in `mtapi_advisor_runs_total{result}`, with the results `done`, `failed` and `rejected`. A `rejected` run is a run that the user started while AI Insights was off, or less than 6 hours after a done run. The `MoneyTrackerAdvisorRunsFailing` alert in home-infrastructure fires when a run failed in the last 6 hours. Rejected runs do not fire it. To find the reason, read the `error` column of the failed rows:

```sh
kubectl -n money-tracker exec money-tracker-db-1 -c postgres -- psql -d money -c \
  "SELECT id, user_id, error, attempts, created_at, finished_at FROM advisor_runs WHERE status = 'failed' ORDER BY finished_at DESC LIMIT 20"
```

- "AI is not available now. Try again later." with `attempts` 3: the gateway failed three times. Read the `advisor attempt failed` lines in the logs of `deploy/money-tracker-api` and the logs of `deploy/money-tracker-ai`. If the Claude token is not valid, see [Rotate the Claude token](#rotate-the-claude-token).
- "AI is not available now. Try again later." with `attempts` 0: the row stayed pending for more than 24 hours. Check that the API pod runs and that `AI_BASE_URL` is set.
- "AI Insights is turned off." or "You can run the advisor once every 6 hours.": the user turned off AI Insights, or started a run too soon. These rows count as `rejected`, not `failed`. This is not a server problem.

The `advisor run failed` lines in the API logs show runs whose data could not be read. These runs count as a failed attempt and get the same retries.
