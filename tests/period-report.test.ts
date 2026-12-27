import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { accounts } from "../src/db/schema";
import { processDepreciation } from "../src/engine/depreciation";
import { postIntent } from "../src/engine/intents";
import { getPeriodReport } from "../src/engine/reports";
import { seedDefaultAccounts } from "../src/engine/seed";
import { formatPeriodReportMarkdown } from "../src/shared/report-markdown";

let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  app = createApp(db);
});

afterEach(() => db.$client.close());

describe("period financial report", () => {
  test("handles empty ledger period gracefully", () => {
    const report = getPeriodReport(db, "2026-01-01", "2026-12-31");
    expect(report.period.monthCount).toBe(12);
    expect(report.period.activeMonthCount).toBe(0);
    expect(report.period.entryCount).toBe(0);
    expect(report.summary.closingNetWorth).toBe(0);
    expect(report.summary.regularSavingsRate).toBeNull();
    expect(report.summary.liquidRunwayMonths).toBeNull();
    expect(report.monthly).toHaveLength(12);
    expect(report.balanceSheet.groups).toHaveLength(0);
    expect(report.fixedAssets.items).toHaveLength(0);
  });

  test("strictly reconciles net worth bridge, balance sheet groups, and monthly series", async () => {
    // Create a subcategory under expense-01 and a restricted (non-liquid) saving account
    db.insert(accounts)
      .values([
        {
          id: "expense-food",
          name: "Dining",
          parentId: "expense-01",
          rootType: "EXPENSE",
          subtype: "OPERATING_EXPENSE",
          currency: "CNY",
          includeInLiquid: false,
        },
        {
          id: "housing-fund",
          name: "Housing Fund",
          rootType: "ASSET",
          subtype: "SAVING",
          currency: "CNY",
          includeInLiquid: false,
        },
      ])
      .run();

    // Prior-year opening balance (2025-12-31)
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2025-12-31",
      description: "Opening cash",
      accountId: "checking",
      amountMinor: 500_000, // ¥5,000
    });
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2025-12-31",
      description: "Opening housing fund",
      accountId: "housing-fund",
      amountMinor: 1_000_000, // ¥10,000
    });

    // Period: 2026-01-01 .. 2026-06-30
    // Mid-period opening adjustment (simulating adding an existing account mid-year)
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-10",
      description: "Opening investment account",
      accountId: "investment",
      amountMinor: 2_000_000, // ¥20,000
    });

    // Regular income in Jan & Feb
    postIntent(db, {
      type: "INCOME",
      entryDate: "2026-01-15",
      description: "Jan Salary",
      receiptAccountId: "checking",
      incomeAccountId: "income",
      amountMinor: 1_500_000, // ¥15,000
    });
    postIntent(db, {
      type: "INCOME",
      entryDate: "2026-02-15",
      description: "Feb Salary",
      receiptAccountId: "checking",
      incomeAccountId: "income",
      amountMinor: 1_500_000, // ¥15,000
    });

    // Regular expense (child category) & extraordinary one-off expense
    postIntent(db, {
      type: "EXPENSE",
      entryDate: "2026-01-20",
      description: "Dinner with friends",
      paymentAccountId: "checking",
      expenseAccountId: "expense-food",
      amountMinor: 120_000, // ¥1,200
    });
    postIntent(db, {
      type: "EXPENSE",
      entryDate: "2026-02-05",
      description: "Family surgery support",
      paymentAccountId: "checking",
      expenseAccountId: "expense-03",
      amountMinor: 800_000, // ¥8,000
      excludeFromBudget: true,
    });

    // Fixed asset purchase + monthly depreciation + investment revaluation
    const bought = postIntent(db, {
      type: "ASSET_BUY",
      entryDate: "2026-01-25",
      description: "Laptop",
      paymentAccountId: "checking",
      amountMinor: 600_000, // ¥6,000
      asset: {
        name: "Work Laptop",
        deprMethod: "STRAIGHT_LINE",
        usefulLifeMonths: 12,
        salvageValueMinor: 0,
      },
    });
    expect(bought.assetId).toBeDefined();

    // Post depreciation through 2026-03
    processDepreciation(db, "2026-03");

    // Revalue investment up from ¥20,000 to ¥23,500 (+¥3,500)
    postIntent(db, {
      type: "INVEST_REVALUE",
      entryDate: "2026-03-31",
      description: "Q1 market gain",
      accountId: "investment",
      targetMarketValueMinor: 2_350_000,
    });

    // Dispose laptop in April for ¥5,200
    postIntent(db, {
      type: "ASSET_DISPOSE",
      entryDate: "2026-04-15",
      description: "Sell laptop",
      assetId: bought.assetId!,
      receiptAccountId: "checking",
      proceedsMinor: 520_000,
    });

    const report = getPeriodReport(db, "2026-01-01", "2026-06-30");

    // 1. Bridge exact double-entry identity
    const bridgeSum =
      report.bridge.openingNetWorth +
      report.bridge.operatingIncome +
      report.bridge.regularExpense +
      report.bridge.extraordinaryExpense +
      report.bridge.investmentRevaluation +
      report.bridge.realizedFx +
      report.bridge.depreciation +
      report.bridge.disposalPnl +
      report.bridge.openingAdjustments;
    expect(bridgeSum).toBe(report.bridge.closingNetWorth);
    expect(report.bridge.openingNetWorth).toBe(1_500_000);
    expect(report.bridge.operatingIncome).toBe(3_000_000);
    expect(report.bridge.regularExpense).toBe(-120_000);
    expect(report.bridge.extraordinaryExpense).toBe(-800_000);
    expect(report.bridge.investmentRevaluation).toBe(350_000);
    expect(report.bridge.openingAdjustments).toBe(2_000_000);
    expect(report.bridge.depreciation).toBeLessThan(0);

    // 2. Monthly cumulative closingNetWorth matches closing balance sheet
    expect(report.monthly).toHaveLength(6);
    expect(report.monthly[report.monthly.length - 1]!.closingNetWorth).toBe(
      report.summary.closingNetWorth,
    );

    // 3. Balance sheet groups sum strictly to opening and closing net worth
    const openGroupSum = report.balanceSheet.groups.reduce((s, g) => s + g.openingMinor, 0);
    const closeGroupSum = report.balanceSheet.groups.reduce((s, g) => s + g.closingMinor, 0);
    expect(openGroupSum).toBe(report.balanceSheet.opening.netWorth);
    expect(closeGroupSum).toBe(report.balanceSheet.closing.netWorth);
    expect(report.balanceSheet.groups.some((g) => g.key === "RESTRICTED_SAVINGS")).toBe(true);

    // 4. Hierarchical expense categories & top outflows
    const basicCat = report.expenseCategories.find((c) => c.accountId === "expense-01");
    expect(basicCat).toBeDefined();
    expect(basicCat!.regularMinor).toBe(120_000);
    expect(basicCat!.children).toHaveLength(1);
    expect(basicCat!.children[0]!.name).toBe("Dining");
    expect(report.topExpenses[0]!.description).toBe("Family surgery support");
    expect(report.topExpenses[0]!.excludeFromBudget).toBe(true);

    // 5. HTTP API endpoint returns matching JSON
    const res = await app.request("/api/reports/period?fromDate=2026-01-01&toDate=2026-06-30");
    expect(res.status).toBe(200);
    const httpReport = await res.json();
    expect(httpReport.summary.closingNetWorth).toBe(report.summary.closingNetWorth);

    // 6. Markdown exporter produces clean bilingual statements
    const mdZh = formatPeriodReportMarkdown(report, { locale: "zh-CN" });
    expect(mdZh).toContain("# Topaz 财务报告（2026-01-01 至 2026-06-30）");
    expect(mdZh).toContain("净资产变动桥");
    expect(mdZh).toContain("Family surgery support");

    const mdEn = formatPeriodReportMarkdown(report, { locale: "en" });
    expect(mdEn).toContain("# Topaz Financial Statement (2026-01-01 – 2026-06-30)");
    expect(mdEn).toContain("Net Worth Bridge");
  });
});
