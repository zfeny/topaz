import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { exchangeRates, fixedAssets, journalEntries, postings } from "../src/db/schema";
import { settleAsset } from "../src/engine/depreciation";
import { postIntent, settleEntry } from "../src/engine/intents";
import { seed } from "../src/engine/seed";

const meta = { entryDate: "2024-02-01", description: "Synthetic" };
const expense = { ...meta, type: "EXPENSE" as const, paymentAccountId: "cash", expenseAccountId: "expense-01", amountMinor: 100 };
const card = { ...expense, amountMinor: undefined, spentCurrency: "USD", spentAmountMinor: 20 };
const asset = { name: "Test asset", usefulLifeMonths: 3, salvageValueMinor: 0, deprMethod: "STRAIGHT_LINE" };
const purchase = { ...meta, type: "ASSET_BUY", paymentAccountId: "cash", asset, amountMinor: 120 };
let db: ReturnType<typeof openDatabase>, app: ReturnType<typeof createApp>;
function configure(threshold: number) {
  const old = process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR;
  try {
    process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = String(threshold);
    app = createApp(db);
  } finally {
    if (old === undefined) delete process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR;
    else process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = old;
  }
}
beforeEach(() => {
  db = openDatabase(":memory:");
  seed(db);
  configure(100);
});
afterEach(() => db.$client.close());

const send = (path: string, data: unknown, method = "POST") => app.request(path, {
  method, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
  body: JSON.stringify(data),
});
const post = (intent: unknown) => send("/api/intents", intent);
const guard = (intent: unknown, flags = {}) => send("/api/intents/guarded", { intent, ...flags });
const tool = async (name: string, args: unknown) => (await (await send("/mcp", {
  jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
})).json()).result;
const count = () => db.select().from(journalEntries).all().length;
const snapshot = async () => {
  const { exportedAt, ...tables } = await (await app.request("/api/export")).json();
  return tables;
};
const foreign = async (currency: string) =>
  (await (await send("/api/accounts", { name: currency, subtype: "CASH", currency })).json()).id;

test("zero disables only the amount check; all structural variants still need a bound confirmation", async () => {
  configure(0);
  expect((await guard(expense)).status).toBe(201);
  const { assetId } = await (await post(purchase)).json();
  const intents = [
    { ...meta, type: "OPENING", kind: "ACCOUNT", accountId: "cash", amountMinor: -1 },
    { ...meta, type: "OPENING", kind: "ASSET", openingMonth: "2024-02",
      asset: { ...asset, purchaseDate: meta.entryDate, purchasePriceMinor: 1 } },
    { ...meta, type: "INVEST_REVALUE", accountId: "investment", targetMarketValueMinor: 1 },
    { ...meta, type: "ASSET_DISPOSE", assetId, receiptAccountId: "cash", proceedsMinor: 0 },
  ];
  db.$client.exec("PRAGMA query_only = ON");
  for (const intent of intents) {
    for (const flags of [{}, { confirm: true }, { dryRun: true, confirm: true }]) {
      expect(await (await guard(intent, flags)).json()).toMatchObject({
        posted: false, requiresConfirm: true, thresholdMinor: 0, reason: "structural_intent", confirmToken: expect.any(String),
      });
    }
  }
  expect(count()).toBe(2);
});

test("a single approval cannot be changed, downgraded, concurrently reused or replayed after deletion", async () => {
  const { confirmToken } = await (await guard(expense)).json();
  const flags = { confirmToken, confirm: true };
  db.$client.exec("PRAGMA query_only = ON");
  for (const change of [{ amountMinor: 1 }, { amountMinor: 101 }, { paymentAccountId: "checking" },
    { description: "changed" }, { tags: ["changed"] }, { entryDate: "2024-02-02" }]) {
    expect(await (await guard({ ...expense, ...change }, flags)).json()).toMatchObject({ posted: false, reason: "invalid_confirmation" });
  }
  expect(await (await guard(expense, { confirmToken })).json()).toMatchObject({ posted: false });
  expect(await (await guard(expense, { ...flags, dryRun: true })).json()).toMatchObject({ posted: false, dryRun: true });
  db.$client.exec("PRAGMA query_only = OFF");
  const ordered = Object.fromEntries(Object.entries(expense).reverse());
  const results = await Promise.all([guard(expense, flags), guard(ordered, flags)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 201]);
  expect(count()).toBe(1);
  const id = db.select().from(journalEntries).get()!.id;
  expect((await app.request("/api/entries/" + id, { method: "DELETE" })).status).toBe(204);
  const replay = await tool("topaz_post_intent", { intent: expense, ...flags });
  expect(JSON.parse(replay.content[0].text)).toMatchObject({ posted: false, reason: "invalid_confirmation" });
  expect(count()).toBe(0);
});

test("approvals expire and cannot authorize a revaluation against a changed starting balance", async () => {
  const intent = { ...meta, type: "INVEST_REVALUE", accountId: "investment", targetMarketValueMinor: 50 };
  const { confirmToken } = await (await guard(intent)).json();
  await post({ ...meta, type: "TRANSFER", fromAccountId: "cash", toAccountId: "investment", amountMinor: 100 });
  // Same absolute delta, opposite direction.
  expect(await (await guard(intent, { confirmToken, confirm: true })).json()).toMatchObject({
    posted: false, reason: "invalid_confirmation", estimatedBaseMinor: 50,
  });
  const fresh = await (await guard(intent)).json();
  const timer = spyOn(performance, "now").mockReturnValue(performance.now() + 301_000);
  try {
    expect(await (await guard(intent, { confirmToken: fresh.confirmToken, confirm: true })).json())
      .toMatchObject({ posted: false, reason: "invalid_confirmation" });
  } finally { timer.mockRestore(); }
  expect(count()).toBe(1);
});

test("misspelled MCP preview flags cannot silently post a small expense or depreciation", async () => {
  await post(purchase);
  expect((await tool("topaz_post_intent", { intent: { ...expense, amountMinor: 1 }, dryrun: true })).isError).toBe(true);
  expect((await tool("topaz_run_depreciation", { yearMonth: "2024-02", dryrun: true })).isError).toBe(true);
  expect(count()).toBe(1);
});

test("manual rates, card actuals and conflicting spend fields cannot suppress the amount guard", async () => {
  const usd = await foreign("USD");
  for (const intent of [
    { ...expense, paymentAccountId: usd, fxRate: 0.01 },
    { ...meta, type: "TRANSFER", fromAccountId: "cash", toAccountId: usd, amountMinor: 1, toFxRate: 0.001 },
    { ...card, actualBaseAmountMinor: 1 },
  ]) {
    expect(await (await guard(intent)).json()).toMatchObject({ posted: false, requiresConfirm: true, reason: "manual_fx" });
  }
  expect((await guard({ ...card, amountMinor: 1 })).status).toBe(400);
  expect((await post({ ...purchase, spentAmountMinor: 1, spentCurrency: "CNY" })).status).toBe(400);
  expect(count()).toBe(0);
});

test("staged quotes stay outside SQLite transactions; FX drift on the other leg invalidates approval", async () => {
  const fromAccountId = await foreign("USD"), toAccountId = await foreign("EUR");
  const transfer = { ...meta, type: "TRANSFER", fromAccountId, toAccountId, amountMinor: 20 };
  const transactions: boolean[] = [];
  let eur = 0.125;
  const feed = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => {
    transactions.push(db.$client.inTransaction);
    return Response.json({ base: "CNY", date: meta.entryDate, rates: { USD: 0.2, EUR: eur } });
  }, { preconnect: fetch.preconnect }));
  try {
    db.$client.exec("PRAGMA query_only = ON");
    const { confirmToken } = await (await guard(transfer)).json();
    eur = 0.1;
    expect(await (await guard(transfer, { confirm: true, confirmToken })).json())
      .toMatchObject({ posted: false, estimatedBaseMinor: 100, reason: "invalid_confirmation" });
    db.$client.exec("PRAGMA query_only = OFF");
    const invalid = { ...purchase, paymentAccountId: fromAccountId, asset: { ...asset, salvageValueMinor: 999 } };
    expect((await post(invalid)).status).toBe(400);
    expect(db.select().from(exchangeRates).all()).toEqual([]);
    expect(count()).toBe(0);
    eur = 0.125;
    // Failure after caching the staged table must roll back the table and leave the token unused.
    const archive = (isArchived: boolean) => send("/api/accounts/" + toAccountId, { isArchived }, "PATCH");
    expect((await archive(true)).status).toBe(200);
    expect((await guard(transfer, { confirm: true, confirmToken })).status).toBe(400);
    expect(db.select().from(exchangeRates).all()).toEqual([]);
    expect(count()).toBe(0);
    expect((await archive(false)).status).toBe(200);
    expect((await guard(transfer, { confirm: true, confirmToken })).status).toBe(201);
    expect(db.select().from(exchangeRates).all()).toHaveLength(3);
    expect(transactions).toEqual([false, false, false, false, false]);
  } finally { feed.mockRestore(); }
});

test("invalid minor units, zero FX legs and overflowing conversions leave no postings; reports reject unsafe totals", async () => {
  const usd = await foreign("USD");
  for (const n of [0, -1, 0.5, NaN, Infinity, -Infinity, 2 ** 53]) {
    expect(() => postIntent(db, { ...card, actualBaseAmountMinor: n })).toThrow();
    expect(() => settleEntry(db, "unused", n)).toThrow(/positive|precision/);
    expect((await guard({ ...expense, amountMinor: n })).status).toBe(400);
  }
  for (const fxRate of [0.001, Number.MAX_VALUE]) {
    expect((await post({ ...expense, paymentAccountId: usd, fxRate })).status).toBe(400);
  }
  expect((await post({ ...meta, type: "TRANSFER", fromAccountId: "cash", toAccountId: usd, amountMinor: 1, toFxRate: 10 })).status).toBe(400);
  expect(count()).toBe(0);
  expect((await post({ ...expense, amountMinor: Number.MAX_SAFE_INTEGER })).status).toBe(201);
  expect((await post({ ...expense, amountMinor: 1 })).status).toBe(201);
  const period = "?fromDate=2024-02-01&toDate=2024-02-29";
  for (const report of ["cashflow" + period, "accrual" + period, "balance-sheet?asOfDate=2024-02-29"]) {
    const res = await app.request("/api/reports/" + report);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("precision");
  }
});

test("stale schedules do not rebook; broken depreciation pairs abort settlement without changing the basis", async () => {
  db.insert(exchangeRates).values({ date: meta.entryDate, fromCurrency: "USD", toCurrency: "CNY", rate: 5 }).run();
  const { entryId } = await (await post({ ...purchase, amountMinor: undefined, spentCurrency: "USD", spentAmountMinor: 20 })).json();
  const stale = db.select().from(fixedAssets).get()!;
  expect(settleAsset(db, stale, "2024-03-31")).toBe(2);
  expect(settleAsset(db, stale, "2024-03-31")).toBe(0);
  expect(count()).toBe(3);
  const charges = db.select().from(postings).where(eq(postings.accountId, "depreciation-exp")).all();
  db.update(postings).set({ accountId: "expense-01" }).where(eq(postings.id, charges[1].id)).run();
  const before = await snapshot();
  const settle = () => send("/api/entries/" + entryId + "/settle", { actualBaseAmountMinor: 120 });
  expect((await settle()).status).toBe(400);
  expect(await snapshot()).toEqual(before);
  db.update(postings).set({ accountId: "depreciation-exp" }).where(eq(postings.id, charges[1].id)).run();
  expect((await Promise.all([settle(), settle()])).map(r => r.status).sort()).toEqual([200, 400]);
  expect(db.$client.query("SELECT entry_id FROM postings GROUP BY entry_id HAVING sum(base_amount) <> 0").all()).toEqual([]);
  expect(db.select().from(fixedAssets).get()!.purchasePriceMinor).toBe(120);
});
