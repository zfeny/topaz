import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { accounts, exchangeRates, fixedAssets, journalEntries, postings } from "../src/db/schema";
import { monthlyCharge, previewAssetValuation, runMonthlyDepreciation } from "../src/engine/depreciation";
import { DomainError, getAccount, getAsset, NotFound } from "../src/engine/domain";
import { postIntent, settleEntry } from "../src/engine/intents";
import { balance, cny, deleteJournalEntry, origBalance, postJournalEntry, replaceJournalEntry } from "../src/engine/ledger";
import { getAccrualReport, getBalanceSheet, getCashflowReport } from "../src/engine/reports";
import { seed } from "../src/engine/seed";

let db: ReturnType<typeof openDatabase>;
const jan = "2024-01-01", end = "2024-12-31";
const meta = { entryDate: jan, description: "Test booking" };
const terms = { name: "Laptop", usefulLifeMonths: 3, salvageValueMinor: 1, deprMethod: "STRAIGHT_LINE" as const };
const buy = (method: "STRAIGHT_LINE" | "SYD" = "STRAIGHT_LINE") => postIntent(db, {
  ...meta, type: "ASSET_BUY", paymentAccountId: "cash", amountMinor: 102, asset: { ...terms, deprMethod: method },
});
const openCash = (amountMinor: number, accountId = "cash") => postIntent(db, {
  ...meta, type: "OPENING", kind: "ACCOUNT", accountId, amountMinor,
});
const invest = (entryDate: string, targetMarketValueMinor: number) => postIntent(db, {
  ...meta, entryDate, type: "INVEST_REVALUE", accountId: "investment", targetMarketValueMinor,
});
const book = (id: string, asOf = end) => balance(db, id, asOf);
const cashflow = () => getCashflowReport(db, jan, end);
const accrual = () => getAccrualReport(db, jan, end);
beforeEach(() => { db = openDatabase(":memory:"); seed(db); });
afterEach(() => { db.$client.close(); });

test("migration enables WAL and foreign keys and reopens an existing file", () => {
  const dir = mkdtempSync(join(import.meta.dir, "sqlite-"));
  try {
    const path = join(dir, "ledger.sqlite");
    const disk = openDatabase(path);
    expect(disk.$client.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(disk.$client.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    seed(disk);
    postIntent(disk, { ...meta, type: "OPENING", kind: "ACCOUNT", accountId: "cash", amountMinor: 42 });
    disk.$client.close();
    const reopened = openDatabase(path);
    seed(reopened);
    expect(balance(reopened, "cash", jan)).toBe(42);
    expect(reopened.select().from(accounts).all()).toHaveLength(17);
    reopened.$client.close();
  } finally { rmSync(dir, { recursive: true }); }
});

test("zero-sum, minimum posting count, safe integers and atomic writes", () => {
  const raw = { ...meta, intentType: "OPENING" as const, cashflowType: "NON_CASH" as const, sourceIntentJson: "{}" };
  for (const lines of [[cny("cash", 0)], [cny("cash", 5), cny("income", -4)],
    [cny("cash", 1.5), cny("income", -1.5)], [cny("cash", 2 ** 53), cny("income", -(2 ** 53))],
    [cny("cash", Number.MAX_SAFE_INTEGER), cny("cash", 2), cny("income", -Number.MAX_SAFE_INTEGER), cny("cash", -1)]]) {
    expect(() => postJournalEntry(db, { ...raw, postings: lines })).toThrow(DomainError);
  }
  expect(() => postJournalEntry(db, { ...raw, postings: [cny("cash", 5), cny("missing", -5)] })).toThrow(NotFound);
  expect(db.select().from(journalEntries).all()).toHaveLength(0);
  expect(db.select().from(postings).all()).toHaveLength(0);
});

test("liquid and liability openings, operating income/expense and transfers reconcile", () => {
  openCash(10000); openCash(1500, "credit"); openCash(600, "receivable");
  postIntent(db, { ...meta, type: "INCOME", receiptAccountId: "checking", incomeAccountId: "income", amountMinor: 2000 });
  postIntent(db, { ...meta, type: "EXPENSE", paymentAccountId: "credit", expenseAccountId: "expense-01", amountMinor: 300 });
  const transfer = postIntent(db, { ...meta, type: "TRANSFER", fromAccountId: "cash", toAccountId: "saving", amountMinor: 400 });
  expect(db.select().from(journalEntries).where(eq(journalEntries.id, transfer.entryId)).get()?.cashflowType).toBe("NON_CASH");
  expect(cashflow().operating).toBe(1700);
  expect(accrual()).toEqual({ operatingIncome: 2000, operatingExpense: 300, regularExpense: 300, extraordinaryExpense: 0, depreciation: 0, disposalPnl: 0, netIncome: 1700 });
  expect(getBalanceSheet(db, jan)).toEqual({ liquid: { CASH: 9600, SAVING: 400, CHECKING: 2000, CREDIT: -1800 },
    liquidNetWorth: 10200, receivable: 600, investmentNet: 0, fixedNet: 0, loanNet: 0, netWorth: 10800 });
  expect(getBalanceSheet(db, "2023-12-31").netWorth).toBe(0);
});

describe("depreciation", () => {
  for (const [method, schedule] of [["STRAIGHT_LINE", [33, 33, 35]], ["SYD", [50, 33, 18]]] as const) {
    test(method + " posts exact cents, catches up missed months and is idempotent", () => {
      const assetId = buy(method).assetId!;
      const asset = getAsset(db, assetId);
      expect([1, 2, 3].map(k => monthlyCharge(asset, k))).toEqual([...schedule]);
      expect(runMonthlyDepreciation(db, "2024-02")).toBe(2);
      expect(runMonthlyDepreciation(db, "2024-01")).toBe(0);
      expect(runMonthlyDepreciation(db, "2024-12")).toBe(1);
      expect(runMonthlyDepreciation(db, "2025-01")).toBe(0);
      expect(book(asset.deprAccountId)).toBe(-101);
      expect(book(asset.deprAccountId, "2024-01-15")).toBe(-schedule[0]);
      expect(book(asset.deprAccountId, "2024-02-01")).toBe(-(schedule[0] + schedule[1]));
      expect(book(asset.deprAccountId, "2024-03-01")).toBe(-101);
      expect(getBalanceSheet(db, end).fixedNet).toBe(1);
      expect(accrual().depreciation).toBe(101);
      expect(cashflow().netCashflow).toBe(-102);
    });
  }
  test("SYD weighting stays exact when intermediate products exceed safe integer precision", () => {
    const cost = Number.MAX_SAFE_INTEGER - 2;
    const a = { ...terms, purchaseDate: jan, purchasePriceMinor: cost, usefulLifeMonths: 24, deprMethod: "SYD" as const };
    const schedule = Array.from({ length: 24 }, (_, i) => BigInt(monthlyCharge(a, i + 1)));
    expect(schedule[0]).toBe((BigInt(cost) - 1n) * 24n / 300n);
    expect(schedule.reduce((n, v) => n + v, 0n)).toBe(BigInt(cost) - 1n);
  });
  test("month-start valuation matches ledger book value with zero discrepancy", () => {
    const id = postIntent(db, { ...meta, entryDate: "2024-02-20", type: "ASSET_BUY",
      paymentAccountId: "cash", amountMinor: 102, asset: terms }).assetId!;
    const asset = getAsset(db, id);
    expect(previewAssetValuation(asset, 0, "2024-02-20")).toEqual({ accumulatedDepreciation: 0, dailyCost: 3, currentNetValue: 102, monthToDateCharge: 33 });
    expect(previewAssetValuation({ ...asset, lastDeprMonth: "2024-02" }, -33, "2024-02-20")).toEqual({ accumulatedDepreciation: 33, dailyCost: 3, currentNetValue: 69, monthToDateCharge: 0 });
    expect(previewAssetValuation({ ...asset, lastDeprMonth: "2024-04" }, -101, end)).toEqual({ accumulatedDepreciation: 101, dailyCost: 0, currentNetValue: 1, monthToDateCharge: 0 });
    expect(book(asset.deprAccountId)).toBe(0);
  });
});

for (const proceeds of [10, 50]) {
  test(`disposal for ${proceeds} settles through disposal month, realizes PnL and reverses atomically`, () => {
    const buyResult = buy();
    const asset = getAsset(db, buyResult.assetId!);
    runMonthlyDepreciation(db, "2024-01");
    const disposal = postIntent(db, { ...meta, type: "ASSET_DISPOSE", entryDate: "2024-02-14", assetId: asset.id,
      receiptAccountId: "checking", proceedsMinor: proceeds });
    expect(book(asset.origAccountId)).toBe(0);
    expect(book(asset.deprAccountId)).toBe(0);
    expect(accrual().disposalPnl).toBe(proceeds - 36);
    expect(accrual().depreciation).toBe(66);
    expect(cashflow().assetDisposeCash).toBe(proceeds);
    expect(getBalanceSheet(db, "2024-01-31").fixedNet).toBe(69);
    expect(getBalanceSheet(db, "2024-02-01").fixedNet).toBe(36);
    expect(getAsset(db, asset.id).status).toBe("DISPOSED");
    expect(getAccount(db, asset.origAccountId).isArchived).toBe(true);
    expect(runMonthlyDepreciation(db, "2025-01")).toBe(0);
    expect(() => deleteJournalEntry(db, buyResult.entryId, true)).toThrow("reverse the disposal");
    expect(() => deleteJournalEntry(db, disposal.entryId)).toThrow("reverse the disposal");
    deleteJournalEntry(db, disposal.entryId, true);
    expect(getAsset(db, asset.id)).toMatchObject({ status: "ACTIVE", lastDeprMonth: "2024-01", disposedDate: null });
    expect(getAccount(db, asset.deprAccountId).isArchived).toBe(false);
    expect(getBalanceSheet(db, end).fixedNet).toBe(69);
    expect(cashflow().assetDisposeCash).toBe(0);
    expect(runMonthlyDepreciation(db, "2024-02")).toBe(1);
  });
}

test("historical asset opening charges equity through opening month and skips the current budget", () => {
  const opened = postIntent(db, { ...meta, entryDate: "2024-02-10", type: "OPENING", kind: "ASSET", openingMonth: "2024-02",
    asset: { ...terms, deprMethod: "SYD", purchaseDate: "2023-12-15", purchasePriceMinor: 1000, usefulLifeMonths: 5 } });
  const asset = getAsset(db, opened.assetId!);
  expect(book(asset.deprAccountId)).toBe(-(333 + 266 + 199));
  expect(book("opening-equity")).toBe(-202);
  expect(getBalanceSheet(db, "2024-02-09").fixedNet).toBe(0);
  expect(runMonthlyDepreciation(db, "2024-02")).toBe(0);
  expect(accrual().netIncome).toBe(0);
  expect(cashflow().netCashflow).toBe(0);
  expect(runMonthlyDepreciation(db, "2024-03")).toBe(1);
  expect(accrual().depreciation).toBe(133);
  expect(() => deleteJournalEntry(db, opened.entryId)).toThrow("dependent");
});

test("revaluation uses the dated ledger balance and stays isolated from cashflow and operating results", () => {
  const transfer = postIntent(db, { ...meta, type: "TRANSFER", fromAccountId: "cash", toAccountId: "investment", amountMinor: 100 });
  expect(db.select().from(journalEntries).where(eq(journalEntries.id, transfer.entryId)).get()?.cashflowType).toBe("INVEST_FLOW");
  postIntent(db, { ...meta, entryDate: "2024-06-01", type: "TRANSFER", fromAccountId: "investment", toAccountId: "checking", amountMinor: 10 });
  invest("2024-02-01", 160);
  invest("2024-03-01", 140);
  expect(book("unrealized-pnl")).toBe(-40);
  expect(getBalanceSheet(db, end).investmentNet).toBe(130);
  expect(getBalanceSheet(db, "2024-02-29").investmentNet).toBe(160);
  expect(cashflow().netCashflow).toBe(0);
  expect(accrual().netIncome).toBe(0);
  expect(() => deleteJournalEntry(db, transfer.entryId)).toThrow("later investment revaluation");
});

test("revaluation closes the entire day to posting, editing, deleting and settling its inputs", () => {
  const transfer = { ...meta, type: "TRANSFER" as const, fromAccountId: "cash", toAccountId: "investment", amountMinor: 100 };
  const { entryId } = postIntent(db, transfer);
  db.insert(exchangeRates).values({ date: jan, fromCurrency: "USD", toCurrency: "CNY", rate: 7 }).run();
  const spend = postIntent(db, { ...meta, type: "EXPENSE", paymentAccountId: "investment",
    expenseAccountId: "expense-01", spentCurrency: "USD", spentAmountMinor: 5 });
  const first = invest(jan, 120);
  expect(() => postIntent(db, transfer)).toThrow("same-day");
  expect(() => openCash(5, "investment")).toThrow("same-day");
  expect(() => deleteJournalEntry(db, entryId)).toThrow("same-day");
  expect(() => settleEntry(db, spend.entryId, 40)).toThrow("same-day");
  expect(() => replaceJournalEntry(db, entryId, tx => postIntent(tx, transfer, entryId))).toThrow("same-day");
  const next = postIntent(db, { ...transfer, entryDate: "2024-01-02" });
  expect(() => replaceJournalEntry(db, next.entryId, tx => postIntent(tx, transfer, next.entryId))).toThrow("same-day");
  expect(book("investment")).toBe(220);

  const last = invest(jan, 130);
  expect(() => deleteJournalEntry(db, first.entryId)).toThrow("same-day");
  replaceJournalEntry(db, last.entryId, tx => postIntent(tx, { ...meta, type: "INVEST_REVALUE",
    accountId: "investment", targetMarketValueMinor: 150 }, last.entryId));
  expect(book("investment", jan)).toBe(150);
  deleteJournalEntry(db, last.entryId);
  expect(book("investment", jan)).toBe(120);
  deleteJournalEntry(db, first.entryId);
  expect(book("investment", jan)).toBe(65);
  expect(() => postIntent(db, transfer)).not.toThrow();
});

test("foreign-currency investment revaluation tracks exact native balance and CNY unrealized PnL", () => {
  db.insert(accounts).values({ id: "usd-inv", name: "USD Invest", rootType: "ASSET", subtype: "INVESTMENT", currency: "USD", includeInLiquid: false }).run();
  postIntent(db, { ...meta, entryDate: "2024-01-01", type: "OPENING", kind: "ACCOUNT", accountId: "usd-inv", amountMinor: 100000, fxRate: 7 });
  postIntent(db, { ...meta, entryDate: "2024-02-01", type: "TRANSFER", fromAccountId: "cash", toAccountId: "usd-inv", amountMinor: 330000, toFxRate: 6.6 });
  expect(origBalance(db, "usd-inv", end)).toBe(150000);
  expect(book("usd-inv")).toBe(1030000);

  const reval = postIntent(db, { ...meta, entryDate: "2024-03-01", type: "INVEST_REVALUE", accountId: "usd-inv", targetMarketValueMinor: 140000, fxRate: 6.8 });
  expect(db.select().from(postings).where(eq(postings.entryId, reval.entryId)).all()).toContainEqual(
    expect.objectContaining({ accountId: "usd-inv", origCurrency: "USD", origAmount: -10000, fxRate: 6.8, baseAmount: -78000 }));
  expect(origBalance(db, "usd-inv", end)).toBe(140000);
  expect(book("usd-inv")).toBe(952000);
  expect(book("unrealized-pnl")).toBe(78000);

  const fxOnly = postIntent(db, { ...meta, entryDate: "2024-04-01", type: "INVEST_REVALUE", accountId: "usd-inv", targetMarketValueMinor: 140000, fxRate: 7 });
  expect(db.select().from(postings).where(eq(postings.entryId, fxOnly.entryId)).all()).toContainEqual(
    expect.objectContaining({ accountId: "usd-inv", origCurrency: "USD", origAmount: 0, fxRate: 7, baseAmount: 28000 }));
  expect(origBalance(db, "usd-inv", end)).toBe(140000);
  expect(book("usd-inv")).toBe(980000);
  expect(book("unrealized-pnl")).toBe(50000);
  expect(cashflow().netCashflow).toBe(0);
  expect(accrual().netIncome).toBe(0);
});

test("foreign-currency expenses lock original minor units and dated CNY rate", () => {
  db.insert(accounts).values({ id: "usd", name: "USD", rootType: "ASSET", subtype: "CASH", currency: "USD", includeInLiquid: true }).run();
  const expense = { ...meta, type: "EXPENSE" as const, paymentAccountId: "usd", expenseAccountId: "expense-01", amountMinor: 101 };
  expect(() => postIntent(db, expense)).toThrow("Missing or invalid USD/CNY");
  db.insert(exchangeRates).values({ date: jan, fromCurrency: "USD", toCurrency: "CNY", rate: 7.125 }).run();
  const posted = postIntent(db, expense);
  db.update(exchangeRates).set({ rate: 8 }).run();
  expect(db.select().from(postings).where(eq(postings.entryId, posted.entryId)).all()).toContainEqual(
    expect.objectContaining({ accountId: "usd", origCurrency: "USD", origAmount: -101, fxRate: 7.125, baseAmount: -720 }));
  expect(cashflow().operating).toBe(-720);
  expect(accrual().operatingExpense).toBe(720);
  postIntent(db, { ...expense, amountMinor: 100, fxRate: 1.005 });
  expect(book("usd")).toBe(-821);
});

test("replacement failure restores cascaded rows and asset state; deletion cleans up paired accounts", () => {
  const before = buy();
  const asset = getAsset(db, before.assetId!);
  expect(() => replaceJournalEntry(db, before.entryId, tx => postIntent(tx, { ...meta, type: "EXPENSE",
    expenseAccountId: "expense-01", paymentAccountId: "missing", amountMinor: 9 }))).toThrow(NotFound);
  expect(getAsset(db, asset.id)).toEqual(asset);
  expect(book(asset.origAccountId)).toBe(102);
  replaceJournalEntry(db, before.entryId, tx => postIntent(tx, { ...meta, type: "EXPENSE",
    expenseAccountId: "expense-01", paymentAccountId: "cash", amountMinor: 99 }, before.entryId));
  expect(db.select().from(fixedAssets).all()).toHaveLength(0);
  expect(() => getAccount(db, asset.deprAccountId)).toThrow(NotFound);
  expect(accrual().operatingExpense).toBe(99);
  deleteJournalEntry(db, before.entryId);
  expect(db.select().from(postings).all()).toHaveLength(0);
});

test("HTTP routes validate external input, expose locked postings and handle asset lifecycle", async () => {
  const app = createApp(db);
  const request = (path: string, method: string, body: unknown) => app.request(path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect((await app.request("/healthz")).status).toBe(200);
  const account = await request("/api/accounts", "POST", { name: "Yen", subtype: "CASH", currency: "JPY" });
  expect(account.status).toBe(201);
  const intent = { ...meta, type: "EXPENSE", paymentAccountId: (await account.json()).id,
    expenseAccountId: "expense-01", amountMinor: 100, fxRate: 0.05 };
  const expense = await request("/api/intents", "POST", intent);
  expect(expense.status).toBe(201);
  expect(book("expense-01")).toBe(500);
  const path = "/api/entries/" + (await expense.json()).entryId;
  expect((await (await app.request(path)).json()).postings).toHaveLength(2);
  expect((await request(path, "PUT", { ...intent, amountMinor: 50 })).status).toBe(200);
  expect(book("expense-01")).toBe(250);
  expect((await app.request(path, { method: "DELETE" })).status).toBe(204);
  expect((await request("/api/intents", "POST", { ...intent, entryDate: "2023-02-29" })).status).toBe(400);
  expect((await request("/api/intents", "POST", { ...intent, paymentAccountId: "missing" })).status).toBe(404);
  expect((await app.request("/api/intents", { method: "POST", headers: { "content-type": "application/json" }, body: "{" })).status).toBe(400);
  expect((await request("/api/assets/run-depreciation", "POST", { yearMonth: "2024-00" })).status).toBe(400);
  const bought = buy();
  const run = await request("/api/assets/run-depreciation", "POST", { yearMonth: "2024-01" });
  expect(await run.json()).toEqual({ entriesPosted: 1 });
  const listing = await app.request("/api/assets?asOfDate=2024-01-31");
  expect((await listing.json())[0].valuation.currentNetValue).toBe(69);
  const disposed = await request("/api/assets/" + bought.assetId + "/dispose", "POST", {
    ...meta, entryDate: "2024-02-02", receiptAccountId: "cash", proceedsMinor: 80,
  });
  expect(disposed.status).toBe(201);
  const disposalPath = "/api/entries/" + (await disposed.json()).entryId;
  expect((await app.request(disposalPath, { method: "DELETE" })).status).toBe(400);
  expect((await app.request(disposalPath + "?reverseDisposal=true", { method: "DELETE" })).status).toBe(204);
  for (const path of ["/api/entries", "/api/accounts", "/api/reports/cashflow?fromDate=2024-01-01&toDate=2024-02-01",
    "/api/reports/accrual?fromDate=2024-01-01&toDate=2024-02-01", "/api/reports/balance-sheet?asOfDate=2024-01-31"]) {
    expect((await app.request(path)).status).toBe(200);
  }
});

test("concurrent monthly runs on separate SQLite connections post each period once", async () => {
  const dir = mkdtempSync(join(import.meta.dir, "concurrent-"));
  const path = join(dir, "ledger.sqlite");
  const disk = openDatabase(path);
  try {
    seed(disk);
    const { assetId } = postIntent(disk, { ...meta, type: "ASSET_BUY", asset: terms, paymentAccountId: "cash", amountMinor: 102 });
    const worker = `
      import { openDatabase } from "./src/db";
      import { runMonthlyDepreciation } from "./src/engine/depreciation";
      const db = openDatabase(process.env.TOPAZ_DB);
      console.log(runMonthlyDepreciation(db, "2024-03"));
      db.$client.close();
    `;
    const run = async () => {
      const child = Bun.spawn([process.execPath, "-e", worker], {
        cwd: join(import.meta.dir, ".."), env: { ...process.env, TOPAZ_DB: path }, stdout: "pipe", stderr: "pipe",
      });
      const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(stderr).toBe("");
      expect(exit).toBe(0);
      return Number(stdout.trim());
    };
    expect((await Promise.all([run(), run()])).sort()).toEqual([0, 3]);
    expect(balance(disk, getAsset(disk, assetId!).deprAccountId, end)).toBe(-101);
  } finally {
    disk.$client.close();
    rmSync(dir, { recursive: true });
  }
});

test("a foreign expense category shares its payment's locked rate and original amount", () => {
  db.insert(accounts).values([
    { id: "eu-bank", name: "EUR Bank", subtype: "CHECKING", rootType: "ASSET", currency: "EUR", includeInLiquid: true },
    { id: "eu-food", name: "EUR Food", subtype: "OPERATING_EXPENSE", rootType: "EXPENSE", currency: "EUR", includeInLiquid: false },
  ]).run();
  const result = postIntent(db, { ...meta, type: "EXPENSE", paymentAccountId: "eu-bank", expenseAccountId: "eu-food",
    amountMinor: 125, fxRate: 7.5 });
  const lines = db.select().from(postings).where(eq(postings.entryId, result.entryId)).all();
  expect(lines).toContainEqual(expect.objectContaining({ origAmount: 125, fxRate: 7.5, baseAmount: 938 }));
  expect(lines).toContainEqual(expect.objectContaining({ origAmount: -125, fxRate: 7.5, baseAmount: -938 }));
});
