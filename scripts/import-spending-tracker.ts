// Imports a Spending Tracker backup (its SQLite file) through the upload API.
//
//   node scripts/import-spending-tracker.ts <backup-file> [--api <url>] [--auth <url>] [--mapping <path>]
//
// The script opens the browser for the login on the auth service (--auth). It shows the mapping and the summary, then asks to import. To change the
// mapping, choose edit: the script writes mapping.json, opens it in $EDITOR and shows
// the new summary. A later run uses the saved mapping.json. The IDs come from the backup
// and the user, so a second import updates the same rows and creates no duplicates.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline/promises";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { isatty } from "node:tty";

import { SCHEMA_VERSION } from "../app/src/generated/schema.ts";
import {
  buildPlan,
  importId,
  proposeMapping,
  refreshMapping,
  validateMapping,
  type Existing,
  type ImportPlan,
  type PlanOptions,
  type Mapping,
  type SourceData,
  type UploadOp,
} from "../app/src/import/spendingTracker/index.ts";
import {
  accessTokenSubject,
  authorizeUrl,
  LOOPBACK_CLIENT_ID,
  LOOPBACK_PORT,
  LOOPBACK_REDIRECT_URI,
  pkceChallenge,
  readCallback,
} from "../app/src/import/loopbackLogin.ts";

const BATCH_SIZE = 200;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isYes(answer: string): boolean {
  return /^y(es)?$/i.test(answer);
}

async function parseArgs(argv: string[]) {
  const args = { backup: "", api: "http://localhost:18082", auth: "http://localhost:8089", mapping: "mapping.json" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--api") args.api = argv[++i] ?? fail("--api needs a URL");
    else if (arg === "--auth") args.auth = argv[++i] ?? fail("--auth needs a URL");
    else if (arg === "--mapping") args.mapping = argv[++i] ?? fail("--mapping needs a path");
    else if (!args.backup) args.backup = arg;
    else fail(`Unknown argument: ${arg}`);
  }
  // A file dropped into the terminal comes with quotes or with "\ " for each space.
  args.backup ||= (await ask("Path of the Spending Tracker backup: ")).replace(/^(['"])(.*)\1$/, "$2").replace(/\\ /g, " ");
  if (!args.backup) {
    fail("Usage: node scripts/import-spending-tracker.ts <backup-file> [--api <url>] [--auth <url>] [--mapping <path>]");
  }
  args.api = args.api.replace(/\/+$/, "");
  if (!URL.canParse(args.api)) fail(`--api is not a URL: ${args.api}`);
  args.auth = args.auth.replace(/\/+$/, "");
  if (!URL.canParse(args.auth)) fail(`--auth is not a URL: ${args.auth}`);
  return args;
}

function readBackup(path: string): SourceData {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name),
    );
    for (const name of ["Profile", "Category", "Transaction", "RecurringTransaction"]) {
      if (!tables.has(name)) fail(`Not a Spending Tracker backup: table ${name} is missing`);
    }
    // The tick values are above Number.MAX_SAFE_INTEGER, so they come out as text.
    const ticks = (row: Record<string, unknown>, key: string) =>
      row[key] === null ? null : BigInt(row[key] as string);
    const all = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
    return {
      profiles: all(`SELECT Id, Name, Colour FROM Profile`) as unknown as SourceData["profiles"],
      categories: all(`SELECT Id, Name, Type, Icon, Colour FROM Category`) as unknown as SourceData["categories"],
      transactions: all(
        `SELECT Id, Type, CAST(Date AS TEXT) AS Date, Amount, Note, ProfileId, CategoryId, RecurringTransactionId
         FROM "Transaction"`,
      ).map((r) => ({ ...r, Date: ticks(r, "Date") })) as unknown as SourceData["transactions"],
      recurring: all(
        `SELECT Id, Type, CAST(Date AS TEXT) AS Date, CAST(EndDate AS TEXT) AS EndDate, Amount, Note,
           RecurringType, RecurringPeriod, ProfileId, CategoryId
         FROM RecurringTransaction`,
      ).map((r) => ({ ...r, Date: ticks(r, "Date"), EndDate: ticks(r, "EndDate") })) as unknown as SourceData["recurring"],
      strategies: (tables.has("Strategy")
        ? all(`SELECT ProfileId, CarryPositiveOnly FROM Strategy`)
        : []) as unknown as SourceData["strategies"],
    };
  } finally {
    db.close();
  }
}

// Piped input is read once: a second readline interface does not get the lines
// that the first one buffered.
let pipedLines: string[] | null = null;
// isatty does not open process.stdin. An open stdin pipe is non-blocking, and
// readFileSync(0) then fails with EAGAIN.
const interactive = isatty(0);

async function ask(question: string): Promise<string> {
  if (!interactive) {
    pipedLines ??= readFileSync(0, "utf8").split(/\r?\n/);
    process.stdout.write(`${question}\n`);
    return (pipedLines.shift() ?? "").trim();
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function postJson(url: string, body: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
}

async function errorCode(res: Response): Promise<string> {
  const text = await res.text();
  try {
    return (JSON.parse(text) as { error?: string }).error ?? `status ${res.status}`;
  } catch {
    return `status ${res.status}`;
  }
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
}

async function discover(issuer: string): Promise<Discovery> {
  const res = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!res.ok) fail(`Cannot read the discovery document of ${issuer}: status ${res.status}`);
  const body = (await res.json()) as Partial<Discovery>;
  if (!body.authorization_endpoint || !body.token_endpoint) {
    fail(`The discovery document of ${issuer} has no authorization or token endpoint`);
  }
  return { authorization_endpoint: body.authorization_endpoint, token_endpoint: body.token_endpoint };
}

// Tries to open the URL in the browser. The printed URL is enough if this fails.
function openBrowser(url: string) {
  try {
    const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The user opens the printed URL.
  }
}

const LOGIN_TIMEOUT_MS = 5 * 60_000;

// Waits for the redirect of the auth service on the loopback address (RFC 8252) and returns the code.
function waitForCode(url: string, state: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      server.closeIdleConnections();
      settle();
    };
    const server = createServer((req, res) => {
      const callback = new URL(req.url ?? "/", LOOPBACK_REDIRECT_URI);
      if (callback.pathname !== "/callback") {
        res.writeHead(404, { Connection: "close" }).end();
        return;
      }
      const result = readCallback(callback, state);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>money-tracker import</title>` +
          `<p>${result.ok ? "You are logged in." : "The login failed."} You can close this tab.</p>`,
      );
      finish(() => (result.ok ? resolve(result.code) : reject(new Error(result.error))));
    });
    const timer = setTimeout(() => finish(() => reject(new Error("no login within 5 minutes"))), LOGIN_TIMEOUT_MS);
    server.on("error", (err) => finish(() => reject(err)));
    server.listen(LOOPBACK_PORT, "127.0.0.1", () => {
      console.log(`Log in in the browser. If it does not open, open this URL:\n\n  ${url}\n`);
      openBrowser(url);
    });
  });
}

// Logs in on the auth service with the authorization code flow, PKCE and a loopback redirect.
async function login(issuer: string): Promise<{ token: string; userId: string }> {
  const { authorization_endpoint, token_endpoint } = await discover(issuer);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  let code: string;
  try {
    code = await waitForCode(authorizeUrl(authorization_endpoint, { codeChallenge: pkceChallenge(verifier), state }), state);
  } catch (err) {
    fail(`Login failed: ${errorText(err)}`);
  }
  const res = await fetch(token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: LOOPBACK_CLIENT_ID,
      redirect_uri: LOOPBACK_REDIRECT_URI,
    }),
  });
  if (!res.ok) fail(`Login failed: the token endpoint answered ${await errorCode(res)}`);
  const body = (await res.json()) as { access_token?: unknown };
  const token = typeof body.access_token === "string" ? body.access_token : "";
  const userId = accessTokenSubject(token);
  if (!userId) fail("Login failed: the token response has no access token with a sub claim");
  return { token, userId };
}

async function readExisting(api: string, token: string): Promise<Existing> {
  const res = await fetch(`${api}/api/import/existing`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) fail(`GET /api/import/existing failed: ${await errorCode(res)}`);
  return (await res.json()) as Existing;
}

function localDate(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

type Rejected = { op: UploadOp; code: string; message: string };

async function sendBatch(api: string, token: string, ops: UploadOp[]): Promise<Response | null> {
  try {
    return await postJson(`${api}/api/sync/upload`, { schema_version: SCHEMA_VERSION, ops }, token);
  } catch {
    return null;
  }
}

async function upload(api: string, token: string, ops: UploadOp[]): Promise<Rejected[]> {
  const rejected: Rejected[] = [];
  const total = Math.ceil(ops.length / BATCH_SIZE);
  for (let n = 0; n < total; n++) {
    const batch = ops.slice(n * BATCH_SIZE, (n + 1) * BATCH_SIZE);
    let res = await sendBatch(api, token, batch);
    if (res === null || res.status === 503) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      res = await sendBatch(api, token, batch);
      if (res === null || res.status === 503) {
        fail(`Upload stopped at batch ${n + 1}. Run the script again; it does not create duplicates.`);
      }
    }
    if (res.status === 401) fail("The session expired. Run the script again; it does not create duplicates.");
    if (res.status !== 200) fail(`Upload failed with status ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { rejected: { index: number; code: string; message: string }[] };
    for (const r of body.rejected) rejected.push({ op: batch[r.index], code: r.code, message: r.message });
    console.log(`batch ${n + 1}/${total}`);
  }
  return rejected;
}

function readMapping(path: string): Mapping {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Mapping;
  } catch (err) {
    fail(`Cannot read ${path}: ${errorText(err)}`);
  }
}

// Writes the mapping, opens it in $EDITOR and reads it again. If the JSON is not
// valid, the editor opens again.
async function editMapping(path: string, mapping: Mapping): Promise<Mapping> {
  if (!interactive) fail("Edit needs a terminal.");
  writeFileSync(path, `${JSON.stringify(mapping, null, 2)}\n`);
  const editor = process.env.VISUAL || process.env.EDITOR || "vi";
  for (;;) {
    const result = spawnSync(`${editor} "${path}"`, { shell: true, stdio: "inherit" });
    if (result.status !== 0) fail(`${editor} exited with status ${result.status}. The mapping is in ${path}.`);
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Mapping;
    } catch (err) {
      console.log(`${path} is not valid JSON: ${errorText(err)}`);
      await ask("Press Enter to open the editor again.");
    }
  }
}

function describe(entry: { name: string; action: string; target?: string; reason?: string }): string {
  if (entry.action === "match") return `${entry.name} -> existing "${entry.target}"`;
  if (entry.action === "create") return `${entry.name} -> new`;
  return `${entry.name} -> skip${entry.reason ? ` (${entry.reason})` : ""}`;
}

function printMapping(mapping: Mapping) {
  console.log(`\nCurrency: ${mapping.currency}`);
  console.log("\nAccounts:");
  for (const entry of Object.values(mapping.accounts)) console.log(`  ${describe(entry)}`);
  console.log("\nCategories:");
  for (const entry of Object.values(mapping.categories)) console.log(`  ${describe(entry)} [${entry.type}]`);
  const rows = mapping.rows_without_account;
  console.log(
    `\nRows without account: ${rows.action === "create" ? `new account "${rows.name}"` : rows.action === "match" ? `existing "${rows.target}"` : "skip"}`,
  );
  const transfers = mapping.unpaired_transfers;
  console.log(
    `Unpaired transfers: ${transfers.action === "import" ? `import into "${transfers.expense_category}" / "${transfers.income_category}"` : `skip${transfers.reason ? ` (${transfers.reason})` : ""}`}`,
  );
  const carry = mapping.carry_adjustments;
  console.log(
    `Carry adjustments: ${carry.action === "import" ? `import into "${carry.category}"` : `skip${carry.reason ? ` (${carry.reason})` : ""}`}`,
  );
}

function printSummary(plan: ImportPlan, mapping: Mapping, existing: Existing) {
  console.log("\nSummary:");
  if (mapping.currency !== existing.currency_code) {
    console.log(`  Warning: the mapping currency ${mapping.currency} is not the account currency ${existing.currency_code || "(none)"}.`);
  }
  for (const [key, count] of Object.entries(plan.counts)) console.log(`  ${key}: ${count}`);
  const groups = new Map<string, string[]>();
  for (const p of plan.problems) groups.set(p.kind, [...(groups.get(p.kind) ?? []), p.message]);
  for (const [kind, messages] of groups) {
    console.log(`\n${kind}: ${messages.length}`);
    for (const message of messages.slice(0, 10)) console.log(`  ${message}`);
  }
}

// Shows the mapping and the summary until the user imports or stops. Returns null when the user stops.
async function confirmPlan(
  path: string,
  mapping: Mapping,
  source: SourceData,
  existing: Existing,
  options: PlanOptions,
): Promise<ImportPlan | null> {
  for (;;) {
    let plan: ImportPlan | null = null;
    const errors = validateMapping(source, mapping, existing);
    if (errors.length > 0) {
      console.log("\nThe mapping has errors:");
      for (const error of errors) console.log(`  ${error}`);
    } else {
      printMapping(mapping);
      plan = buildPlan(source, mapping, existing, options);
      printSummary(plan, mapping, existing);
    }

    const choices = plan ? "[y]es / [e]dit mapping / [N]o" : "[e]dit mapping / [N]o";
    const answer = (await ask(`\nImport? ${choices} `)).toLowerCase();
    if (plan && isYes(answer)) return plan;
    if (answer !== "e" && answer !== "edit") return null;
    mapping = await editMapping(path, mapping);
  }
}

async function main() {
  const args = await parseArgs(process.argv.slice(2));
  if (!existsSync(args.backup)) fail(`No such file: ${args.backup}`);
  let source: SourceData;
  try {
    source = readBackup(args.backup);
  } catch (err) {
    fail(`Cannot read ${args.backup} as a Spending Tracker backup: ${errorText(err)}`);
  }

  const { protocol, hostname } = new URL(args.api);
  if (protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    console.log(`Warning: ${args.api} is not a local address, and http:// sends the access token as plain text.`);
    if (!isYes(await ask("Continue? (y/N) "))) return;
  }

  let token: string, userId: string, existing: Existing;
  try {
    ({ token, userId } = await login(args.auth));
  } catch (err) {
    fail(`Cannot log in at ${args.auth}: ${errorText(err)}`);
  }
  try {
    existing = await readExisting(args.api, token);
  } catch (err) {
    fail(`Cannot reach ${args.api}: ${errorText(err)}`);
  }

  let mapping: Mapping;
  if (existsSync(args.mapping)) {
    console.log(`Using ${args.mapping}.`);
    const refreshed = refreshMapping(source, readMapping(args.mapping), existing);
    mapping = refreshed.mapping;
    for (const change of refreshed.changes) console.log(`  ${change}`);
  } else {
    mapping = proposeMapping(source, existing);
  }

  const hash = createHash("sha256").update(readFileSync(args.backup)).digest("hex");
  const plan = await confirmPlan(args.mapping, mapping, source, existing, {
    userId,
    importBatchId: importId("batch", hash, userId),
    today: localDate(),
  });
  if (!plan) return;

  const rejected = await upload(args.api, token, plan.ops);
  console.log(`Applied ${plan.ops.length - rejected.length} ops.`);
  for (const r of rejected) {
    const externalId = r.op.data.external_id ? ` ${String(r.op.data.external_id)}` : "";
    console.log(`Rejected ${r.op.table} ${r.op.id}${externalId}: ${r.code} ${r.message}`);
  }
  if (rejected.length > 0) process.exit(1);
}

await main();
