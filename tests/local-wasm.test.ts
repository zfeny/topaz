import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import initSqlJs from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import { Hono } from "hono";
import { attachApiErrorHandler, registerApiRoutes } from "../src/api";
import { openDatabase } from "../src/db";
import { MIGRATIONS, migrateSqlJs } from "../src/db/migrations";
import type { DB } from "../src/db/types";
import { seedDemoLedger } from "../src/demo-seed";
import { seedDefaultAccounts, seedMinimalAccounts } from "../src/engine/seed";
import { getPeriodReport } from "../src/engine/reports";
import { exportLedger, getUserSettings, listAccounts, listAssets, listEntries } from "../src/queries";

describe("local WASM engine & binary SQLite parity", () => {
  it("embedded migrations match drizzle/meta/_journal.json and drizzle/*.sql exactly", () => {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as {
      entries: { tag: string; when: number }[];
    };
    expect(MIGRATIONS.map((m) => ({ tag: m.tag, when: m.when }))).toEqual(
      journal.entries.map((e) => ({ tag: e.tag, when: e.when })),
    );
    for (const m of MIGRATIONS) {
      const sqlText = readFileSync(join("drizzle", `${m.tag}.sql`), "utf8");
      const fileStmts = sqlText
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean);
      expect(m.statements.map((s) => s.trim())).toEqual(fileStmts);
    }
  });

  it("runs the full Hono API on sql.js WASM and exports a .sqlite binary readable by bun:sqlite", async () => {
    const SQL = await initSqlJs();
    const rawDb = new SQL.Database();
    migrateSqlJs(rawDb);
    const db = drizzle(rawDb) as unknown as DB;
    seedDefaultAccounts(db);

    const app = new Hono();
    attachApiErrorHandler(app);
    registerApiRoutes(app, db);

    const req = async (path: string, init?: RequestInit) => {
      const res = await app.fetch(new Request(`http://local.topaz${path}`, init));
      const body = res.status === 204 ? undefined : await res.json();
      return { status: res.status, body };
    };

    // 1. Health & bootstrap
    const health = await req("/api/health");
    expect(health.status).toBe(200);
    expect(health.body.ok).toBe(true);

    // 2. Post opening balance, income, expense, asset purchase, depreciation, and goal
    const post = (payload: unknown) =>
      req("/api/intents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

    expect(
      (
        await post({
          type: "OPENING",
          kind: "ACCOUNT",
          entryDate: "2026-01-01",
          description: "Opening cash",
          accountId: "cash",
          amountMinor: 500000,
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await post({
          type: "INCOME",
          entryDate: "2026-01-15",
          description: "Salary",
          incomeAccountId: "income",
          receiptAccountId: "cash",
          amountMinor: 2000000,
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await post({
          type: "EXPENSE",
          entryDate: "2026-01-20",
          description: "Lunch",
          expenseAccountId: "expense-01",
          paymentAccountId: "cash",
          amountMinor: 8500,
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await post({
          type: "ASSET_BUY",
          entryDate: "2026-01-22",
          description: "Laptop",
          paymentAccountId: "cash",
          amountMinor: 1200000,
          asset: {
            name: "Laptop",
            deprMethod: "SYD",
            usefulLifeMonths: 36,
            salvageValueMinor: 120000,
          },
        })
      ).status,
    ).toBe(201);

    const depr = await req("/api/assets/run-depreciation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ yearMonth: "2026-02" }),
    });
    expect(depr.status).toBe(200);
    expect(depr.body.entriesPosted).toBe(2);

    const goal = await req("/api/goals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Japan Trip",
        kind: "EXPENSE",
        targetMinor: 1500000,
        targetDate: "2026-12-01",
      }),
    });
    expect(goal.status).toBe(201);

    const boot = await req("/api/bootstrap?month=2026-02&asOfDate=2026-02-28");
    expect(boot.status).toBe(200);
    expect(boot.body.balanceSheet.netWorth).toBeGreaterThan(0);
    expect(boot.body.assets.length).toBe(1);

    const goalsOverview = await req("/api/goals/overview?asOfDate=2026-03-05");
    expect(goalsOverview.status).toBe(200);
    expect(goalsOverview.body.goals.goals.length).toBe(1);

    const report = await req("/api/reports/period?fromDate=2026-01-01&toDate=2026-03-05");
    expect(report.status).toBe(200);
    expect(report.body.bridge.closingNetWorth).toBeGreaterThan(0);
    expect(report.body.bridge.depreciation).toBeLessThan(0);

    // 3. Export raw .sqlite bytes from WASM and open with native bun:sqlite (openDatabase)
    const exportedBytes = rawDb.export();
    const wasmSnapshot = exportLedger(db);
    rawDb.close();

    const dir = mkdtempSync(join(tmpdir(), "topaz-wasm-"));
    try {
      const dbPath = join(dir, "from-wasm.sqlite");
      writeFileSync(dbPath, exportedBytes);

      const nativeDb = openDatabase(dbPath);
      try {
        const nativeAccounts = listAccounts(nativeDb);
        const nativeEntries = listEntries(nativeDb);
        const nativeSettings = getUserSettings(nativeDb);
        const nativeSnapshot = exportLedger(nativeDb);

        expect(nativeAccounts.length).toBe(wasmSnapshot.accounts.length);
        expect(nativeEntries.length).toBe(wasmSnapshot.entries.length);
        expect(nativeSnapshot.postings.length).toBe(wasmSnapshot.postings.length);
        expect(nativeSnapshot.assets.length).toBe(1);
        expect(nativeSnapshot.goals.length).toBe(1);
        expect(nativeSettings.defaultDepreciationMethod).toBe(wasmSnapshot.settings.defaultDepreciationMethod);

        // And re-importing back into a fresh sql.js DB via raw bytes preserves everything
        const rawDb2 = new SQL.Database(readFileSync(dbPath));
        migrateSqlJs(rawDb2); // idempotent on already-migrated DB
        const db2 = drizzle(rawDb2) as unknown as DB;
        expect(listEntries(db2).length).toBe(nativeEntries.length);
        rawDb2.close();
      } finally {
        nativeDb.$client.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("seeds the interactive Demo ledger cleanly on any date including the 1st of a month", async () => {
    const SQL = await initSqlJs();
    for (const testDate of ["2026-12-28", "2026-03-01"]) {
      const rawDb = new SQL.Database();
      migrateSqlJs(rawDb);
      const db = drizzle(rawDb) as unknown as DB;
      seedDemoLedger(db, testDate);

      const entries = listEntries(db);
      const assets = listAssets(db, testDate);
      const accts = listAccounts(db);
      const unsettled = entries.filter((e) => e.settlementStatus === "ESTIMATED");
      expect(entries.length).toBeGreaterThan(35);
      expect(assets.length).toBe(3);
      expect(assets.some((a) => a.deprMethod === "MARKET_VALUED")).toBe(true);
      expect(accts.some((a) => a.subtype === "LOAN" && !a.includeInLiquid)).toBe(true);
      expect(unsettled.length).toBe(1);
      expect(unsettled[0]!.spentCurrency).toBe("USD");

      const report = getPeriodReport(db, `${testDate.slice(0, 7)}-01`, testDate);
      const b = report.bridge;
      expect(
        b.openingNetWorth +
          b.operatingIncome +
          b.regularExpense +
          b.extraordinaryExpense +
          b.investmentRevaluation +
          b.realizedFx +
          b.depreciation +
          b.disposalPnl +
          b.openingAdjustments,
      ).toBe(b.closingNetWorth);
      expect(report.bridge.closingNetWorth).toBeGreaterThan(0);
      rawDb.close();
    }
  });

  it("seedMinimalAccounts keeps financial accounts empty for fresh local ledgers while keeping system accounts and categories", async () => {
    const SQL = await initSqlJs();
    const rawDb = new SQL.Database();
    migrateSqlJs(rawDb);
    const db = drizzle(rawDb) as unknown as DB;
    seedMinimalAccounts(db);

    const accts = listAccounts(db);
    const financialSubtypes = new Set(["CASH", "CHECKING", "SAVING", "CREDIT", "RECEIVABLE", "INVESTMENT"]);
    expect(accts.filter((a) => financialSubtypes.has(a.subtype))).toHaveLength(0);
    expect(accts.some((a) => a.id === "opening-equity")).toBe(true);
    expect(accts.some((a) => a.subtype === "OPERATING_EXPENSE")).toBe(true);
    expect(accts.some((a) => a.subtype === "OPERATING_INCOME")).toBe(true);
    rawDb.close();
  });
});
