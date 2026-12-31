import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import type { PeriodReport } from "./engine/period-report";
import { formatPeriodReportMarkdown } from "./shared/report-markdown";

const help = `Usage: topaz [--url URL] [--token TOKEN | --token-file PATH] [--json] COMMAND
  health
  accounts
  entries [--account ID] [--from DATE] [--to DATE] [--q TEXT] [--limit N] [--offset N]
  entry ID
  assets [--as-of DATE]
  goals [--as-of DATE]
  report cashflow|accrual|period --from DATE --to DATE [--format json|md] [--lang en|zh-CN]
  report balance-sheet [--as-of DATE]
  fx --currency CCY [--date DATE]
  post (--data JSON | --stdin) [--dry-run] [--confirm --confirm-token TOKEN]
  settle ENTRY_ID --actual-base-minor N
  depreciate [--month YYYY-MM] [--dry-run]
  export [--out FILE]
  restore --in FILE --confirm

Dates use YYYY-MM-DD (omitted client defaults use UTC; server boundaries follow TOPAZ_TZ_OFFSET_HOURS).
depreciate defaults to the latest completed month unless --month is given.
Post accepts one intent object (run \`topaz post --help\` for JSON examples).
A confirmation block prints the result and exits 4.
After approval, pass --confirm and the returned --confirm-token with the same intent.
Use --help or -h for this help.`;

const postHelp = `Usage: topaz post (--data JSON | --stdin) [--dry-run] [--confirm --confirm-token TOKEN]

Amounts are integer minor units (e.g. 3500 = 35.00 in a 2-decimal currency). Run \`topaz accounts\` to list account IDs.

Examples:
  Expense:   {"type":"EXPENSE","entryDate":"2026-12-01","description":"Coffee","paymentAccountId":"cash","expenseAccountId":"expense-01","amountMinor":3500}
  FX Card:   {"type":"EXPENSE","entryDate":"2026-12-01","description":"Hotel","paymentAccountId":"credit","expenseAccountId":"expense-02","spentCurrency":"USD","spentAmountMinor":10000}
  Income:    {"type":"INCOME","entryDate":"2026-12-01","description":"Salary","receiptAccountId":"checking","incomeAccountId":"income","amountMinor":2000000}
  Transfer:  {"type":"TRANSFER","entryDate":"2026-12-01","description":"ATM","fromAccountId":"checking","toAccountId":"cash","amountMinor":50000}
  Opening:   {"type":"OPENING","kind":"ACCOUNT","entryDate":"2026-01-01","description":"Opening","accountId":"checking","amountMinor":5000000}
  Asset Buy: {"type":"ASSET_BUY","entryDate":"2026-10-01","description":"Laptop","paymentAccountId":"checking","amountMinor":1200000,"asset":{"name":"Laptop","usefulLifeMonths":36,"salvageValueMinor":200000,"deprMethod":"STRAIGHT_LINE"}}
  Revalue:   {"type":"INVEST_REVALUE","entryDate":"2026-12-31","description":"Mark to market","accountId":"investment","targetMarketValueMinor":1500000}`;

class UsageError extends Error {}
class ClientError extends Error {}

const string = { type: "string" } as const;
const flag = { type: "boolean" } as const;
const globals = { help: { ...flag, short: "h" }, json: flag, url: string, token: string, "token-file": string };
const options = {
  ...globals, account: string, from: string, to: string, q: string, limit: string, offset: string, "as-of": string,
  currency: string, date: string, data: string, stdin: flag, "dry-run": flag, confirm: flag,
  "actual-base-minor": string, "confirm-token": string, month: string, out: string, in: string, format: string, lang: string,
};

function parse(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch {
    // Parser errors can include raw arguments, including credentials.
    throw new UsageError("Invalid option or missing value. See topaz --help.");
  }
}
type Flags = ReturnType<typeof parse>["values"];

function config(flags: Flags) {
  let file: ReturnType<typeof parseEnv> = {};
  try {
    file = parseEnv(readFileSync(join(homedir(), ".config/topaz/cli.env"), "utf8"));
  } catch { /* Optional defaults. */ }
  const env = process.env;
  const port = env.PORT || file.PORT || "10412";
  const base = flags.url ?? env.TOPAZ_URL ?? file.TOPAZ_URL ?? `http://127.0.0.1:${port}`;
  const url = URL.parse(base);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new UsageError("Expected a Topaz HTTP(S) URL without credentials, query or fragment");

  let token = (flags.token ?? env.TOPAZ_AUTH_TOKEN)?.trim();
  let path = flags["token-file"] ?? env.TOPAZ_AUTH_TOKEN_FILE;
  if (!token && path === undefined) {
    token = file.TOPAZ_AUTH_TOKEN?.trim();
    path = file.TOPAZ_AUTH_TOKEN_FILE;
  }
  if (!token && path !== undefined) {
    try { token = readFileSync(path, "utf8").trim(); }
    catch { throw new ClientError("Cannot read Topaz token file"); }
    if (!token) throw new ClientError("Empty Topaz token file");
  }
  if (token && /[\r\n]/.test(token)) throw new ClientError("Invalid Topaz token");
  return { base: url.href.replace(/\/+$/, ""), token };
}

type Plan = { path: string; query?: Record<string, string | undefined>; body?: unknown };

async function plan({ positionals, values: v }: ReturnType<typeof parse>): Promise<Plan> {
  const [command, arg] = positionals;
  const local = (Object.keys(v) as (keyof Flags)[]).filter(key => !Object.hasOwn(globals, key));
  const check = (count: number, ...allowed: (keyof Flags)[]) => {
    if (positionals.length !== count || local.some(key => !allowed.includes(key)))
      throw new UsageError("Unexpected option or wrong number of arguments. See topaz --help.");
  };
  for (const [key, value] of Object.entries(v)) {
    if (typeof value === "string" && !value.trim()) throw new UsageError(`Empty --${key}`);
  }
  for (const date of [v.from, v.to, v["as-of"], v.date]) {
    if (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date)) throw new UsageError("Expected a valid date (YYYY-MM-DD)");
  }
  if (v.from && v.to && v.from > v.to) throw new UsageError("--from must not follow --to");
  const integer = (key: "limit" | "offset" | "actual-base-minor", min: number, max = Number.MAX_SAFE_INTEGER) => {
    const raw = v[key], n = Number(raw);
    if (!raw || !/^\d+$/.test(raw) || n < min || n > max) throw new UsageError(`Invalid or missing --${key}`);
    return n;
  };
  const today = new Date().toISOString().slice(0, 10);
  const range = { fromDate: v.from, toDate: v.to };
  switch (command) {
    case "health":
      check(1);
      return { path: "/healthz" };
    case "accounts":
      check(1);
      return { path: "/api/accounts" };
    case "entries":
      check(1, "account", "from", "to", "q", "limit", "offset");
      if (v.limit) integer("limit", 1, 200);
      if (v.offset) integer("offset", 0);
      return { path: "/api/entries", query: { ...range, accountId: v.account, q: v.q, limit: v.limit, offset: v.offset } };
    case "entry":
    case "settle": {
      if (!arg?.trim() || arg === "." || arg === "..") throw new UsageError("Expected an entry ID");
      const path = "/api/entries/" + encodeURIComponent(arg);
      if (command === "entry") {
        check(2);
        return { path };
      }
      check(2, "actual-base-minor");
      return { path: path + "/settle", body: { actualBaseAmountMinor: integer("actual-base-minor", 1) } };
    }
    case "assets":
      check(1, "as-of");
      return { path: "/api/assets", query: { asOfDate: v["as-of"] } };
    case "goals":
      check(1, "as-of");
      return { path: "/api/goals/overview", query: { asOfDate: v["as-of"] ?? today } };
    case "report":
      if (arg === "balance-sheet") {
        check(2, "as-of");
        return { path: "/api/reports/balance-sheet", query: { asOfDate: v["as-of"] ?? today } };
      }
      if (arg === "period") {
        check(2, "from", "to", "format", "lang");
        if (!v.from || !v.to) throw new UsageError("Expected report period --from DATE --to DATE");
        if (v.format && !["json", "md"].includes(v.format)) throw new UsageError("Expected --format json|md");
        if (v.lang && !["en", "zh-CN"].includes(v.lang)) throw new UsageError("Expected --lang en|zh-CN");
        return { path: "/api/reports/period", query: range };
      }
      check(2, "from", "to");
      if (!["cashflow", "accrual"].includes(arg) || !v.from || !v.to)
        throw new UsageError("Expected report cashflow|accrual|period --from DATE --to DATE or report balance-sheet");
      return { path: "/api/reports/" + arg, query: range };
    case "fx":
      check(1, "currency", "date");
      if (!v.currency || !/^[A-Z]{3}$/.test(v.currency)) throw new UsageError("Expected --currency CCY");
      return { path: "/api/fx/rate", query: { currency: v.currency, date: v.date ?? today } };
    case "post": {
      check(1, "data", "stdin", "dry-run", "confirm", "confirm-token");
      if (v["confirm-token"] && !v.confirm) throw new UsageError("--confirm-token requires --confirm");
      if (Boolean(v.stdin) === Boolean(v.data)) throw new UsageError("Provide exactly one of --data JSON or --stdin");
      let intent: unknown;
      try { intent = JSON.parse(v.data ?? await Bun.stdin.text()); }
      catch { throw new UsageError("Expected valid intent JSON"); }
      if (!intent || typeof intent !== "object" || Array.isArray(intent)) throw new UsageError("Expected an intent object");
      return { path: "/api/intents/guarded", body: {
        intent, dryRun: v["dry-run"], confirm: v.confirm, confirmToken: v["confirm-token"],
      } };
    }
    case "depreciate": {
      check(1, "month", "dry-run");
      if (v.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(v.month)) throw new UsageError("Expected --month YYYY-MM");
      const now = new Date();
      const lastDayOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
      const defaultMonth = now.getUTCDate() >= lastDayOfMonth
        ? `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`
        : (() => {
            const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
            return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;
          })();
      return { path: "/api/assets/run-depreciation", body: { yearMonth: v.month ?? defaultMonth, dryRun: v["dry-run"] } };
    }
    case "export":
      check(1, "out");
      return { path: "/api/export" };
    case "restore": {
      check(1, "in", "confirm");
      if (!v.in) throw new UsageError("Expected --in FILE");
      if (!v.confirm) throw new UsageError("restore replaces the entire ledger; pass --confirm to proceed");
      let snapshot: unknown;
      try { snapshot = JSON.parse(readFileSync(v.in, "utf8")); }
      catch { throw new ClientError("Cannot read or parse backup JSON file"); }
      return { path: "/api/import", body: { confirm: true, snapshot } };
    }
    default: throw new UsageError("Missing or unknown command. See topaz --help.");
  }
}

async function request({ base, token }: ReturnType<typeof config>, { path, query, body }: Plan) {
  const url = new URL(base + path);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  const headers = new Headers({ Accept: "application/json" });
  if (token) headers.set("Authorization", "Bearer " + token);
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(url, {
    method: body ? "POST" : "GET", headers, body: JSON.stringify(body), redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof result?.error === "string" ? ": " + result.error : "";
    throw new ClientError(`HTTP ${response.status}${detail}`);
  }
  if (!result || typeof result !== "object") throw new ClientError("Invalid Topaz JSON response");
  return result;
}

export async function main(args: string[]) {
  let token: string | undefined;
  const json = args.includes("--json");
  const redact = (text: string) => token ? text.replaceAll(token, "[redacted]") : text;
  const print = (value: unknown) => console.log(JSON.stringify(value,
    (_, field) => typeof field === "string" ? redact(field) : field, json ? undefined : 2));
  try {
    const parsed = parse(args);
    const { values: flags, positionals: [command] } = parsed;
    if (flags.help) {
      const text = command === "post" ? postHelp : help;
      if (json) print({ help: text });
      else console.log(text);
      return 0;
    }
    const action = await plan(parsed);
    const settings = config(flags);
    token = settings.token;
    const result = await request(settings, action);
    if (command === "health") {
      print({ health: result, auth: await request(settings, { path: "/api/auth/status" }) });
    } else if (flags.out) {
      try { writeFileSync(flags.out, JSON.stringify(result) + "\n", { flag: "wx", mode: 0o600 }); }
      catch { throw new ClientError("Cannot create export file (use a new, writable path)"); }
      print({ saved: true });
    } else if (command === "report" && parsed.positionals[1] === "period" && flags.format === "md") {
      const md = formatPeriodReportMarkdown(result as PeriodReport, {
        locale: flags.lang === "zh-CN" ? "zh-CN" : "en",
      });
      if (json) print({ markdown: md });
      else process.stdout.write(md);
    } else if (command === "post" && !flags["dry-run"] && result.posted !== true) {
      if (result.requiresConfirm !== true) throw new ClientError("Server did not confirm posting");
      print(result);
      return 4;
    } else {
      print(result);
    }
    return 0;
  } catch (error) {
    const usage = error instanceof UsageError;
    const message = usage || error instanceof ClientError ? error.message : "Topaz request failed";
    const safe = redact(message);
    console.error(json ? JSON.stringify({ error: safe }) : safe);
    return usage ? 2 : 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
