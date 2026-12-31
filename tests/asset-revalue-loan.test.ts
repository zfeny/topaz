import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { attachApiErrorHandler, registerApiRoutes } from "../src/api";
import { openDatabase, type DB } from "../src/db";
import { previewAssetValuation, runMonthlyDepreciation } from "../src/engine/depreciation";
import { getAccount, getAsset } from "../src/engine/domain";
import { getFireSummary } from "../src/engine/fire";
import { postIntent } from "../src/engine/intents";
import { deleteJournalEntry } from "../src/engine/ledger";
import { getAccrualReport, getBalanceSheet, getCashflowReport, getPeriodReport } from "../src/engine/reports";
import { seedDefaultAccounts } from "../src/engine/seed";
import { getSubscriptionSummary } from "../src/engine/subscriptions";
import { postGuarded } from "../src/guard";
import { bootstrap } from "../src/queries";

let db: ReturnType<typeof openDatabase>;

function testApp(database: DB) {
  const app = new Hono();
  attachApiErrorHandler(app);
  registerApiRoutes(app, database);
  return app;
}

beforeEach(() => {
  db = openDatabase(":memory:");
  seedDefaultAccounts(db);
});

afterEach(() => {
  db.$client.close();
});

describe("MARKET_VALUED fixed assets & ASSET_REVALUE price calibration", () => {
  it("skips monthly depreciation, reports 0 dailyCost and 0 fixed burn, and calibrates both up and down without affecting cashflow or budget", () => {
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening bank",
      accountId: "checking",
      amountMinor: 500_000_00,
    });

    const home = postIntent(db, {
      type: "OPENING",
      kind: "ASSET",
      entryDate: "2026-01-01",
      openingMonth: "2026-01",
      description: "Primary residence",
      asset: {
        name: "Primary Residence",
        purchaseDate: "2024-06-15",
        purchasePriceMinor: 280_000_000,
        deprMethod: "MARKET_VALUED",
        usefulLifeMonths: 1,
        salvageValueMinor: 0,
      },
    });
    const assetId = home.assetId!;

    // Running depreciation across multiple months posts 0 entries for MARKET_VALUED assets
    expect(runMonthlyDepreciation(db, "2026-06")).toBe(0);

    const valuedBefore = previewAssetValuation(getAsset(db, assetId), 0, "2026-06-15");
    expect(valuedBefore.currentNetValue).toBe(280_000_000);
    expect(valuedBefore.accumulatedDepreciation).toBe(0);
    expect(valuedBefore.dailyCost).toBe(0);
    expect(valuedBefore.monthToDateCharge).toBe(0);

    // Excluded from Fixed Monthly Burn and FIRE FI Capital, included in Total Net Worth
    expect(getSubscriptionSummary(db, "2026-06-15").monthlyDepreciationMinor).toBe(0);
    const fire = getFireSummary(db, "2026-06-15");
    expect(fire.capital.fiCapitalMinor).toBe(500_000_00);
    expect(getBalanceSheet(db, "2026-06-15").fixedNet).toBe(280_000_000);

    // Calibrate down (impairment: 280M -> 268M = -12M)
    const down = postIntent(db, {
      type: "ASSET_REVALUE",
      entryDate: "2026-04-20",
      description: "Neighborhood comps write-down",
      assetId,
      targetMarketValueMinor: 268_000_000,
    });
    expect(getBalanceSheet(db, "2026-04-30").fixedNet).toBe(268_000_000);
    expect(getCashflowReport(db, "2026-04-01", "2026-04-30").operatingSpend).toBe(0);
    expect(getAccrualReport(db, "2026-04-01", "2026-04-30").operatingExpense).toBe(0);

    // Calibrate up (appreciation: 268M -> 295M = +27M)
    const up = postIntent(db, {
      type: "ASSET_REVALUE",
      entryDate: "2026-06-10",
      description: "Market rebound calibration",
      assetId,
      targetMarketValueMinor: 295_000_000,
    });
    expect(getBalanceSheet(db, "2026-06-15").fixedNet).toBe(295_000_000);
    const boot = bootstrap(db, "2026-06", "2026-06-15");
    const valuedAsset = boot.assets[0] as unknown as { bookValueMinor: number; valuation: { currentNetValue: number } };
    expect(valuedAsset.bookValueMinor).toBe(295_000_000);
    expect(valuedAsset.valuation.currentNetValue).toBe(295_000_000);

    // Period report bridge reconciles to the exact fen
    const report = getPeriodReport(db, "2026-02-01", "2026-06-30");
    const b = report.bridge;
    expect(b.investmentRevaluation).toBe(15_000_000); // -12M + 27M = +15M net appreciation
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

    // Cannot delete earlier calibration while a later calibration exists
    expect(() => deleteJournalEntry(db, down.entryId)).toThrow(/newer asset market calibrations/i);

    // Deleting the latest calibration cleanly reverts carrying value without deleting the asset
    deleteJournalEntry(db, up.entryId);
    expect(getBalanceSheet(db, "2026-06-15").fixedNet).toBe(268_000_000);
    expect(getAsset(db, assetId).status).toBe("ACTIVE");
  });

  it("supports calibrating a depreciating asset and disposing an appreciated asset cleanly", () => {
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening cash",
      accountId: "checking",
      amountMinor: 5_000_000,
    });
    const laptop = postIntent(db, {
      type: "ASSET_BUY",
      entryDate: "2026-01-10",
      description: "Buy laptop",
      paymentAccountId: "checking",
      amountMinor: 1_200_000,
      asset: {
        name: "Laptop",
        deprMethod: "STRAIGHT_LINE",
        usefulLifeMonths: 12,
        salvageValueMinor: 0,
      },
    });
    const assetId = laptop.assetId!;
    expect(runMonthlyDepreciation(db, "2026-02")).toBe(2); // -100k * 2 = -200k => book = 1,000,000
    expect(getBalanceSheet(db, "2026-02-28").fixedNet).toBe(1_000_000);

    // User calibrates resale price up to 1,300,000 (positive deprAccount balance +100,000 net!)
    postIntent(db, {
      type: "ASSET_REVALUE",
      entryDate: "2026-02-20",
      description: "Collector edition market bump",
      assetId,
      targetMarketValueMinor: 1_300_000,
    });
    expect(getBalanceSheet(db, "2026-02-28").fixedNet).toBe(1_300_000);

    // Dispose on 2026-02-25 for 1,350,000 => gain over carrying value = +50,000, fixedNet zeroes out
    postIntent(db, {
      type: "ASSET_DISPOSE",
      entryDate: "2026-02-25",
      description: "Sold laptop",
      assetId,
      receiptAccountId: "checking",
      proceedsMinor: 1_350_000,
    });
    expect(getBalanceSheet(db, "2026-02-28").fixedNet).toBe(0);
    expect(getAccrualReport(db, "2026-02-01", "2026-02-28").disposalPnl).toBe(50_000);
  });

  it("guards ASSET_REVALUE behind confirmation token in MCP guard", async () => {
    const gold = postIntent(db, {
      type: "OPENING",
      kind: "ASSET",
      entryDate: "2026-01-01",
      openingMonth: "2026-01",
      description: "Gold bar",
      asset: {
        name: "Gold Bar",
        purchaseDate: "2025-12-01",
        purchasePriceMinor: 5_000_000,
        deprMethod: "MARKET_VALUED",
        usefulLifeMonths: 1,
        salvageValueMinor: 0,
      },
    });
    const intent = {
      type: "ASSET_REVALUE" as const,
      entryDate: "2026-03-01",
      description: "Spot price update",
      assetId: gold.assetId!,
      targetMarketValueMinor: 5_600_000,
    };
    const preview = await postGuarded(db, { intent }, 100_000);
    expect(preview.posted).toBe(false);
    if (preview.posted) throw new Error("Expected confirmation");
    expect(preview.requiresConfirm).toBe(true);
    expect(preview.confirmToken).toBeTruthy();

    const committed = await postGuarded(
      db,
      { intent, confirm: true, confirmToken: preview.confirmToken },
      100_000,
    );
    expect(committed.posted).toBe(true);
    expect(getBalanceSheet(db, "2026-03-01").fixedNet).toBe(5_600_000);
  });
});

describe("LOAN long-term liabilities subtype & HTTP API", () => {
  it("creates LOAN with includeInLiquid=false, excludes from liquid/FIRE, reports under LONG_TERM_LIABILITIES, and supports principal transfer", async () => {
    const app = testApp(db);

    // Reject liquid LOAN
    const bad = await app.request("/api/accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bad Loan", subtype: "LOAN", currency: "CNY", includeInLiquid: true }),
    });
    expect(bad.status).toBe(400);

    // Create Mortgage LOAN
    const ok = await app.request("/api/accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Home Mortgage", subtype: "LOAN", currency: "CNY" }),
    });
    expect(ok.status).toBe(201);
    const loan = (await ok.json()) as { id: string; rootType: string; subtype: string; includeInLiquid: boolean };
    expect(loan.rootType).toBe("LIABILITY");
    expect(loan.subtype).toBe("LOAN");
    expect(loan.includeInLiquid).toBe(false);

    // Opening cash + opening mortgage + opening home
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening cash",
      accountId: "checking",
      amountMinor: 10_000_000,
    });
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening mortgage",
      accountId: loan.id,
      amountMinor: 120_000_000,
    });
    const home = postIntent(db, {
      type: "OPENING",
      kind: "ASSET",
      entryDate: "2026-01-01",
      openingMonth: "2026-01",
      description: "Home",
      asset: {
        name: "Home",
        purchaseDate: "2024-01-01",
        purchasePriceMinor: 250_000_000,
        deprMethod: "MARKET_VALUED",
        usefulLifeMonths: 1,
        salvageValueMinor: 0,
      },
    });

    const bsBefore = getBalanceSheet(db, "2026-01-01");
    expect(bsBefore.liquidNetWorth).toBe(10_000_000);
    expect(bsBefore.loanNet).toBe(-120_000_000);
    expect(bsBefore.fixedNet).toBe(250_000_000);
    expect(bsBefore.netWorth).toBe(140_000_000);

    // FIRE ignores illiquid home and mortgage
    const fire = getFireSummary(db, "2026-01-15");
    expect(fire.capital.usableLiquidMinor).toBe(10_000_000);
    expect(fire.capital.fiCapitalMinor).toBe(10_000_000);

    // Monthly principal repayment transfer reduces checking and reduces loan debt, netWorth unchanged
    postIntent(db, {
      type: "TRANSFER",
      entryDate: "2026-02-05",
      description: "Mortgage principal",
      fromAccountId: "checking",
      toAccountId: loan.id,
      amountMinor: 400_000,
    });
    const bsAfter = getBalanceSheet(db, "2026-02-28");
    expect(bsAfter.liquidNetWorth).toBe(9_600_000);
    expect(bsAfter.loanNet).toBe(-119_600_000);
    expect(bsAfter.netWorth).toBe(140_000_000);

    // HTTP POST /api/assets/:id/revalue works cleanly
    const revalRes = await app.request(`/api/assets/${home.assetId}/revalue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entryDate: "2026-02-15",
        description: "Comps update",
        targetMarketValueMinor: 245_000_000,
      }),
    });
    expect(revalRes.status).toBe(201);

    // Period report puts LOAN in LONG_TERM_LIABILITIES and reconciles cleanly
    const report = getPeriodReport(db, "2026-02-01", "2026-02-28");
    const loanGroup = report.balanceSheet.groups.find((g) => g.key === "LONG_TERM_LIABILITIES");
    expect(loanGroup).toBeDefined();
    expect(loanGroup!.openingMinor).toBe(-120_000_000);
    expect(loanGroup!.closingMinor).toBe(-119_600_000);
    const groupSum = report.balanceSheet.groups.reduce((s, g) => s + g.closingMinor, 0);
    expect(groupSum).toBe(report.balanceSheet.closing.netWorth);
  });
});

describe("Migration 0007 upgrade safety from populated pre-0007 SQLite DB", () => {
  it("migrates populated tables cleanly with foreign_key_check=0 and unlocks LOAN, MARKET_VALUED, ASSET_REVALUE", () => {
    const dir = mkdtempSync(join(tmpdir(), "topaz-mig0007-"));
    const dbPath = join(dir, "pre0007.sqlite");
    try {
      // Build a real pre-0007 database by running migrations 0000..0006 directly
      const raw = new Database(dbPath);
      raw.exec(`
        CREATE TABLE "__drizzle_migrations" (
          id SERIAL PRIMARY KEY,
          hash text NOT NULL,
          created_at numeric
        );
      `);
      const journal = JSON.parse(readFileSync(join(import.meta.dir, "../drizzle/meta/_journal.json"), "utf8")) as {
        entries: { idx: number; when: number; tag: string }[];
      };
      for (const entry of journal.entries.filter((e) => e.idx <= 6)) {
        const sqlText = readFileSync(join(import.meta.dir, `../drizzle/${entry.tag}.sql`), "utf8");
        for (const stmt of sqlText.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
          raw.exec(stmt);
        }
        raw.query(`INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)`).run(entry.tag, entry.when);
      }
      // Populate pre-0007 rows across accounts, journal_entries, postings, fixed_assets, subscriptions
      raw.exec(`
        INSERT INTO accounts (id, name, root_type, subtype, currency, include_in_liquid) VALUES
          ('checking', 'Checking', 'ASSET', 'CHECKING', 'CNY', 1),
          ('opening-equity', 'Opening Equity', 'EQUITY', 'OPENING_EQUITY', 'CNY', 0),
          ('unrealized-pnl', 'Unrealized PnL', 'EQUITY', 'UNREALIZED_PNL', 'CNY', 0),
          ('expense-01', 'Living', 'EXPENSE', 'OPERATING_EXPENSE', 'CNY', 0),
          ('asset-orig-1', 'Camera', 'ASSET', 'FIXED_ORIG', 'CNY', 0),
          ('asset-depr-1', 'Camera depr', 'ASSET', 'FIXED_DEPR', 'CNY', 0);
        INSERT INTO journal_entries (id, entry_date, description, intent_type, cashflow_type, source_intent_json) VALUES
          ('e1', '2026-01-01', 'Opening', 'OPENING', 'NON_CASH', '{}'),
          ('e2', '2026-01-05', 'Buy camera', 'ASSET_BUY', 'CAPEX', '{}');
        INSERT INTO postings (id, entry_id, account_id, orig_currency, orig_amount, fx_rate, base_amount) VALUES
          ('p1', 'e1', 'checking', 'CNY', 500000, 1, 500000),
          ('p2', 'e1', 'opening-equity', 'CNY', -500000, 1, -500000),
          ('p3', 'e2', 'asset-orig-1', 'CNY', 100000, 1, 100000),
          ('p4', 'e2', 'checking', 'CNY', -100000, 1, -100000);
        INSERT INTO fixed_assets (id, name, orig_account_id, depr_account_id, purchase_date, purchase_price_minor, salvage_value_minor, useful_life_months, depr_method, status) VALUES
          ('fa1', 'Camera', 'asset-orig-1', 'asset-depr-1', '2026-01-05', 100000, 10000, 36, 'STRAIGHT_LINE', 'ACTIVE');
        INSERT INTO subscriptions (id, name, amount_minor, currency, billing_cycle, next_billing_date, payment_account_id, expense_account_id) VALUES
          ('sub1', 'Cloud', 6800, 'CNY', 'MONTHLY', '2026-02-01', 'checking', 'expense-01');
      `);
      raw.close();

      // Now open via openDatabase -> runs 0007_asset_revalue_and_loan.sql cleanly!
      const upgraded = openDatabase(dbPath);
      try {
        const fkViolations = upgraded.$client.query("PRAGMA foreign_key_check").all();
        expect(fkViolations).toHaveLength(0);
        expect(getBalanceSheet(upgraded, "2026-01-31").liquidNetWorth).toBe(400000);
        expect(getBalanceSheet(upgraded, "2026-01-31").fixedNet).toBe(100000);
        expect(getAsset(upgraded, "fa1").name).toBe("Camera");

        // Verify new constraints work on upgraded DB
        upgraded.$client
          .query(
            `INSERT INTO accounts (id, name, root_type, subtype, currency, include_in_liquid) VALUES ('loan1', 'Mortgage', 'LIABILITY', 'LOAN', 'CNY', 0)`,
          )
          .run();
        expect(getAccount(upgraded, "loan1").subtype).toBe("LOAN");

        const reval = postIntent(upgraded, {
          type: "ASSET_REVALUE",
          entryDate: "2026-01-20",
          description: "Resale check",
          assetId: "fa1",
          targetMarketValueMinor: 95000,
        });
        expect(reval.entryId).toBeTruthy();
        expect(getBalanceSheet(upgraded, "2026-01-31").fixedNet).toBe(95000);
      } finally {
        upgraded.$client.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
