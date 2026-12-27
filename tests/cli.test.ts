import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { exchangeRates, journalEntries } from "../src/db/schema";
import { seed } from "../src/engine/seed";

const bin = join(import.meta.dir, "../bin/topaz");
const token = crypto.randomUUID();
const date = "2024-03-12";
const expense = {
  type: "EXPENSE", entryDate: date, description: "Sample", paymentAccountId: "cash", expenseAccountId: "expense-01",
  amountMinor: 100,
};
const large = { ...expense, amountMinor: 1000 };
const opening = {
  type: "OPENING", kind: "ACCOUNT", entryDate: date, description: "Opening", accountId: "cash", amountMinor: 1,
};
let home: string, db: ReturnType<typeof openDatabase>, server: Bun.Server<unknown>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "topaz-cli-"));
  db = openDatabase(":memory:");
  seed(db);
  const previous = process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR;
  try {
    process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = "1000";
    app = createApp(db, { authToken: token });
  } finally {
    if (previous === undefined) delete process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR;
    else process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = previous;
  }
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
});
afterEach(async () => {
  await server.stop(true);
  db.$client.close();
  rmSync(home, { recursive: true });
});

// Exercise the actual executable with an isolated home and no inherited Topaz settings.
async function run(args: string[], env: Record<string, string> = { TOPAZ_AUTH_TOKEN: token }, stdin = "") {
  const child = Bun.spawn([bin, ...args, "--json"], {
    cwd: home, env: { HOME: home, PATH: dirname(process.execPath) + ":" + process.env.PATH, PORT: String(server.port), ...env },
    stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  expect(out + err).not.toContain(token);
  return { code, out, err };
}
async function json(args: string[], code = 0, stdin = "") {
  const result = await run(args, undefined, stdin);
  expect(result.err).toBe("");
  expect(result.code).toBe(code);
  return JSON.parse(result.out);
}
const post = (intent: unknown, ...options: string[]) => ["post", "--data", JSON.stringify(intent), ...options];

test("help and usage errors do not reach the ledger", async () => {
  expect((await json(["-h"])).help).toContain("post");
  for (const args of [
    [], ["missing"], ["accounts", "unexpected"], ["entry"], ["entries", "--from", "2024-02-30"],
    ["entries", "--limit", "201"], ["report", "cashflow", "--from", date], ["report", "other"],
    ["fx"], ["settle", "id", "--actual-base-minor", "1.1"], ["depreciate", "--month", "2024-13"],
    ["post"], ["post", "--data", "invalid"], post(expense, "--stdin"), post(expense, "--as-of", date),
    post(expense, "--dryrun"), ["post", "--confirm", "--data"],
  ]) {
    const { code, out, err } = await run(args);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(JSON.parse(err).error).toBeTruthy();
  }
  expect(db.select().from(journalEntries).all()).toHaveLength(0);
});

test("auth, network and API failures use stderr and never echo credentials", async () => {
  const wrong = crypto.randomUUID();
  const denied = await run(["--token", wrong, "accounts"]);
  expect(denied.code).toBe(1);
  expect(denied.out).toBe("");
  expect(denied.err).not.toContain(wrong);
  expect(JSON.parse(denied.err).error).toContain("401");
  const missing = await run(["entries", "--account", token]);
  expect(missing.code).toBe(1);
  expect(JSON.parse(missing.err).error).toContain("404");
  const preview = await json(post({ ...expense, description: token }, "--dry-run"));
  expect(preview.description).toBe("[redacted]");
  await server.stop(true);
  const offline = await run(["accounts", "--token", wrong]);
  expect(offline.code).toBe(1);
  expect(offline.out + offline.err).not.toContain(wrong);
  expect(JSON.parse(offline.err).error).toBeTruthy();
});

test("cli.env, environment, URL and token overrides and trimmed token files", async () => {
  const dir = join(home, ".config/topaz");
  mkdirSync(dir, { recursive: true });
  const config = join(dir, "cli.env"), path = join(home, "token file");
  writeFileSync(path, "  " + token + "\n");
  writeFileSync(config, `TOPAZ_URL="${server.url}"\nTOPAZ_AUTH_TOKEN_FILE='${path}' # default\n`);
  expect((await run(["accounts"], {})).code).toBe(0);
  writeFileSync(config, `TOPAZ_URL=${server.url}wrong\nTOPAZ_AUTH_TOKEN=wrong\n`);
  const url = server.url.href, env = { TOPAZ_URL: url, TOPAZ_AUTH_TOKEN: token };
  expect((await run(["accounts"], env)).code).toBe(0);
  writeFileSync(join(home, "wrong"), "wrong");
  expect((await run(["accounts", "--token-file", "wrong"], env)).code).toBe(0);
  expect((await run(["--url", url, "accounts", "--token", token], {
    TOPAZ_URL: url + "wrong", TOPAZ_AUTH_TOKEN: "wrong",
  })).code).toBe(0);
  expect((await run(["accounts", "--token-file", path], {
    TOPAZ_URL: url, TOPAZ_AUTH_TOKEN_FILE: "absent",
  })).code).toBe(0);
  expect((await run(["accounts"], { TOPAZ_URL: url, TOPAZ_AUTH_TOKEN_FILE: path })).code).toBe(0);
  for (const result of [
    await run(["accounts", "--token-file", "absent"], { TOPAZ_URL: url }),
    await run(["accounts"], { TOPAZ_URL: url, TOPAZ_AUTH_TOKEN_FILE: "absent" }),
  ]) {
    expect(result.code).toBe(1);
    expect(JSON.parse(result.err).error).toContain("token file");
  }
});

test("health, accounts, entry history, reports, FX and export over authenticated HTTP", async () => {
  expect(await json(["health"])).toMatchObject({ health: { ok: true }, auth: { authenticated: true, authEnabled: true } });
  expect(await json(["accounts"])).toContainEqual(expect.objectContaining({ id: "cash" }));
  const { entry } = await json(post(expense));
  expect(await json(["entry", entry.entryId])).toMatchObject({ id: entry.entryId, description: expense.description });
  expect(await json(["entries", "--account", "cash", "--from", date, "--to", date, "--limit", "1", "--offset", "0"]))
    .toMatchObject([{ id: entry.entryId, accountBaseAmount: -100 }]);
  expect(await json(["entries", "--offset", "1"])).toEqual([]);
  expect(await json(["entries", "--to", "2024-03-11"])).toEqual([]);
  expect(await json(["entries", "--from", "2024-03-13"])).toEqual([]);
  const range = ["--from", date, "--to", date];
  expect((await json(["report", "cashflow", ...range])).netCashflow).toBe(-100);
  expect((await json(["report", "accrual", ...range])).operatingExpense).toBe(100);
  expect((await json(["report", "balance-sheet", "--as-of", "2024-03-11"])).netWorth).toBe(0);
  expect((await json(["report", "balance-sheet"])).netWorth).toBe(-100);
  expect(await json(["fx", "--currency", "CNY", "--date", date])).toMatchObject({ rate: 1, date });
  expect((await json(["fx", "--currency", "CNY"])).date).toBe(new Date().toISOString().slice(0, 10));
  const snapshot = await json(["export"]);
  expect(snapshot.entries[0].id).toBe(entry.entryId);
  expect(await json(["export", "--out", "snapshot.json"])).toEqual({ saved: true });
  expect(JSON.parse(readFileSync(join(home, "snapshot.json"), "utf8")).postings).toEqual(snapshot.postings);
  expect((await run(["export", "--out", "snapshot.json"])).code).toBe(1);
});

test("preview wins over confirm, blocks exit 4, confirmed stdin posts exactly once", async () => {
  db.$client.exec("PRAGMA query_only = ON");
  const preview = await json(post(large, "--dry-run", "--confirm"));
  expect(preview).toMatchObject({
    posted: false, dryRun: true, requiresConfirm: true, thresholdMinor: 1000, estimatedBaseMinor: 1000,
  });
  expect(await json(post(expense, "--dry-run"))).toMatchObject({ posted: false, requiresConfirm: false });
  for (const [intent, reason] of [[large, "amount_threshold"], [opening, "structural_intent"]] as const) {
    expect(await json(post(intent), 4)).toMatchObject({
      posted: false, dryRun: false, requiresConfirm: true, reason, description: intent.description,
    });
  }
  expect(db.select().from(journalEntries).all()).toHaveLength(0);
  db.$client.exec("PRAGMA query_only = OFF");
  expect(await json(post(large, "--confirm"), 4)).toMatchObject({ posted: false, requiresConfirm: true });
  const args = ["post", "--stdin", "--confirm", "--confirm-token", preview.confirmToken];
  const result = await json(args, 0, JSON.stringify(large));
  expect(result.posted).toBe(true);
  expect(await json(args, 4, JSON.stringify(large))).toMatchObject({ posted: false, reason: "invalid_confirmation" });
  expect(db.select().from(journalEntries).all()).toMatchObject([{ id: result.entry.entryId }]);
});

test("uncached card spend never writes on block; posting caches the same quote and permits settlement", async () => {
  const feed = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () =>
    Response.json({ date, base: "CNY", rates: { USD: 0.125 } }), { preconnect: fetch.preconnect }));
  try {
    const card = { ...expense, amountMinor: undefined, spentCurrency: "USD", spentAmountMinor: 125 };
    db.$client.exec("PRAGMA query_only = ON");
    const block = await json(post(card), 4);
    expect(block).toMatchObject({ estimatedBaseMinor: 1000, reason: "amount_threshold" });
    expect(db.select().from(exchangeRates).all()).toHaveLength(0);
    db.$client.exec("PRAGMA query_only = OFF");
    const { entry } = await json(post(card, "--confirm", "--confirm-token", block.confirmToken));
    expect(feed).toHaveBeenCalledTimes(2);
    expect(await json(["fx", "--currency", "USD", "--date", date])).toMatchObject({ source: "cache", rate: 8 });
    expect(await json(["settle", entry.entryId, "--actual-base-minor", "1010"])).toMatchObject({ settlementStatus: "SETTLED" });
    expect((await json(["entry", entry.entryId])).postings.map((p: { baseAmount: number }) => p.baseAmount).sort())
      .toEqual([-1010, 1010]);
  } finally { feed.mockRestore(); }
});

test("asset valuation and depreciation preview, posting and repeat", async () => {
  const asset = { name: "Desk", salvageValueMinor: 0, usefulLifeMonths: 2, deprMethod: "STRAIGHT_LINE" };
  const { entry } = await json(post({ type: "ASSET_BUY", description: "Desk", entryDate: date,
    paymentAccountId: "cash", amountMinor: 200, asset }));
  expect(await json(["assets", "--as-of", "2024-03-11"])).toEqual([]);
  expect(await json(["assets", "--as-of", date])).toMatchObject([{ id: entry.assetId, bookValueMinor: 200 }]);
  const runMonth = ["depreciate", "--month", "2024-03"];
  db.$client.exec("PRAGMA query_only = ON");
  expect(await json([...runMonth, "--dry-run"])).toMatchObject({
    dryRun: true, entriesPosted: 0, entries: [{ entryDate: "2024-03-31", intentType: "DEPRECIATION" }],
  });
  expect((await json(["assets"]))[0].lastDeprMonth).toBeNull();
  expect(db.select().from(journalEntries).all()).toHaveLength(1);
  db.$client.exec("PRAGMA query_only = OFF");
  expect(await json(runMonth)).toEqual({ entriesPosted: 1 });
  expect(await json(runMonth)).toEqual({ entriesPosted: 0 });
  expect((await json(["depreciate", "--dry-run"])).entries).toHaveLength(1);
});

test("guarded API matches MCP preview and block; strict confirmation and 201 success", async () => {
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const send = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
  const path = "/api/intents/guarded";
  let confirmToken: string;
  for (const dryRun of [true, false]) {
    const input = { intent: opening, dryRun };
    const response = await send(path, input);
    expect(response.status).toBe(200);
    const mcp = await send("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "topaz_post_intent", arguments: input } });
    const { confirmToken: httpToken, ...httpResult } = await response.json();
    const { confirmToken: mcpToken, ...mcpResult } = JSON.parse((await mcp.json()).result.content[0].text);
    expect(httpResult).toEqual(mcpResult);
    expect(httpToken).toBeTruthy();
    expect(mcpToken).toBeTruthy();
    expect(httpToken).not.toBe(mcpToken);
    confirmToken = mcpToken;
  }
  expect((await send(path, { intent: opening, confirm: "true" })).status).toBe(400);
  expect((await send(path, { intent: opening, dryrun: true })).status).toBe(400);
  expect(db.select().from(journalEntries).all()).toHaveLength(0);
  const confirmed = await send(path, { intent: opening, confirm: true, confirmToken: confirmToken! });
  expect(confirmed.status).toBe(201);
  expect(await confirmed.json()).toMatchObject({ posted: true, entry: { entryId: expect.any(String) } });
});

test("a failed guarded post never follows redirects, retries or falls back to the Web endpoint", async () => {
  const calls: unknown[] = [];
  let status = 404;
  const proxy = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      calls.push([req.method, new URL(req.url).pathname, await req.json()]);
      return Response.json({ error: "Unavailable" }, { status, headers: { Location: "/api/intents" } });
    },
  });
  try {
    for (status of [404, 503, 307]) {
      const result = await run(post(expense), { TOPAZ_URL: proxy.url.href });
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(JSON.parse(result.err).error).toBeTruthy();
      expect(calls.splice(0)).toEqual([["POST", "/api/intents/guarded", { intent: expense }]]);
    }
  } finally { await proxy.stop(true); }
});
