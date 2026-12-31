import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { attachApiErrorHandler, registerApiRoutes } from "../src/api";
import { openDatabase, type DB } from "../src/db";
import { postIntent } from "../src/engine/intents";
import { getAccrualReport, getBalanceSheet, getCashflowReport, getPeriodReport } from "../src/engine/reports";
import { seedDefaultAccounts } from "../src/engine/seed";
import {
  decodeCsvBytes,
  guessCategoryAccountId,
  markDuplicateImportRows,
  parseStatementCsv,
} from "../src/shared/csv-import";

function freshDb() {
  const db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  return db;
}

function testApp(database: DB) {
  const app = new Hono();
  attachApiErrorHandler(app);
  registerApiRoutes(app, database);
  return app;
}

describe("v0.5.0 EXPENSE_REFUND & reconciliation", () => {
  test("expense refund offsets expense category and cashflow without inflating income", () => {
    const db = freshDb();
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-12-01",
      description: "Opening cash",
      accountId: "cash",
      amountMinor: 100_000,
    });
    postIntent(db, {
      type: "EXPENSE",
      entryDate: "2026-12-10",
      description: "Winter coat",
      paymentAccountId: "cash",
      expenseAccountId: "expense-02",
      amountMinor: 50_000,
    });
    postIntent(db, {
      type: "EXPENSE_REFUND",
      entryDate: "2026-12-12",
      description: "Partial refund: Winter coat",
      receiptAccountId: "cash",
      expenseAccountId: "expense-02",
      amountMinor: 20_000,
    });

    const cashflow = getCashflowReport(db, "2026-12-01", "2026-12-31");
    expect(cashflow.operatingSpend).toBe(30_000);
    expect(cashflow.regularSpend).toBe(30_000);
    expect(cashflow.operating).toBe(-30_000);

    const accrual = getAccrualReport(db, "2026-12-01", "2026-12-31");
    expect(accrual.operatingIncome).toBe(0);
    expect(accrual.operatingExpense).toBe(30_000);
    expect(accrual.regularExpense).toBe(30_000);
    expect(accrual.netIncome).toBe(-30_000);

    const sheet = getBalanceSheet(db, "2026-12-31");
    expect(sheet.liquid.CASH).toBe(70_000);
    expect(sheet.netWorth).toBe(70_000);

    const period = getPeriodReport(db, "2026-12-01", "2026-12-31");
    expect(period.summary.income).toBe(0);
    expect(period.summary.regularExpense).toBe(30_000);
    expect(period.expenseCategories[0]?.totalMinor).toBe(30_000);
    expect(period.bridge.closingNetWorth).toBe(70_000);
  });

  test("credit card refund reduces liability balance and one-off refund respects budget exclusion", () => {
    const db = freshDb();
    postIntent(db, {
      type: "EXPENSE",
      entryDate: "2026-12-05",
      description: "Flight ticket",
      paymentAccountId: "credit",
      expenseAccountId: "expense-04",
      amountMinor: 100_000,
      excludeFromBudget: true,
    });
    postIntent(db, {
      type: "EXPENSE_REFUND",
      entryDate: "2026-12-08",
      description: "Refund: Flight ticket",
      receiptAccountId: "credit",
      expenseAccountId: "expense-04",
      amountMinor: 40_000,
      excludeFromBudget: true,
    });

    const cashflow = getCashflowReport(db, "2026-12-01", "2026-12-31");
    expect(cashflow.regularSpend).toBe(0);
    expect(cashflow.extraordinarySpend).toBe(60_000);
    const accrual = getAccrualReport(db, "2026-12-01", "2026-12-31");
    expect(accrual.regularExpense).toBe(0);
    expect(accrual.extraordinaryExpense).toBe(60_000);

    const sheet = getBalanceSheet(db, "2026-12-31");
    expect(sheet.liquid.CREDIT).toBe(-60_000);
  });

  test("liability equity reconciliation matches actual debt sign convention", () => {
    const db = freshDb();
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-12-01",
      description: "Initial card debt",
      accountId: "credit",
      amountMinor: 300_000, // 3,000 owed -> -300,000 in ledger
    });
    // Reconcile debt from 3,000 up to 3,200 (diff = -20,000; LIABILITY opening takes -diff = +20,000)
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-12-15",
      description: "Balance reconciliation: Credit",
      accountId: "credit",
      amountMinor: 20_000,
    });
    const sheet = getBalanceSheet(db, "2026-12-31");
    expect(sheet.liquid.CREDIT).toBe(-320_000);
    expect(getAccrualReport(db, "2026-12-01", "2026-12-31").operatingExpense).toBe(0);
  });

  test("POST /api/intents/batch posts atomically and rolls back on any row error", async () => {
    const db = freshDb();
    const app = testApp(db);

    const okRes = await app.request("/api/intents/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: [
          {
            type: "INCOME",
            entryDate: "2026-12-01",
            description: "Salary",
            receiptAccountId: "checking",
            incomeAccountId: "income",
            amountMinor: 1_000_000,
          },
          {
            type: "EXPENSE",
            entryDate: "2026-12-02",
            description: "Lunch",
            paymentAccountId: "checking",
            expenseAccountId: "expense-01",
            amountMinor: 3_500,
          },
          {
            type: "TRANSFER",
            entryDate: "2026-12-03",
            description: "Move to saving",
            fromAccountId: "checking",
            toAccountId: "saving",
            amountMinor: 200_000,
          },
        ],
      }),
    });
    expect(okRes.status).toBe(201);
    const okJson = await okRes.json();
    expect(okJson.count).toBe(3);

    // Atomic rollback test: row 2 references a non-existent category
    const failRes = await app.request("/api/intents/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: [
          {
            type: "EXPENSE",
            entryDate: "2026-12-04",
            description: "Should roll back",
            paymentAccountId: "checking",
            expenseAccountId: "expense-01",
            amountMinor: 1_000,
          },
          {
            type: "EXPENSE",
            entryDate: "2026-12-05",
            description: "Bad category",
            paymentAccountId: "checking",
            expenseAccountId: "nonexistent-cat",
            amountMinor: 2_000,
          },
        ],
      }),
    });
    expect(failRes.status).toBe(400);
    const failJson = await failRes.json();
    expect(failJson.error).toContain("Row 2");

    // Verify first row was rolled back
    const sheet = getBalanceSheet(db, "2026-12-31");
    expect(sheet.liquid.CHECKING).toBe(796_500);
    expect(sheet.liquid.SAVING).toBe(200_000);
  });
});

describe("v0.5.0 CSV import parser", () => {
  test("parses WeChat Pay CSV with preamble, currency symbols, neutral rows and refunded status", () => {
    const sample = [
      "微信支付账单明细,,,,,,,,",
      "昵称：[测试用户],,,,,,,,",
      "----------------------微信支付账单明细列表--------------------,,,,,,,,",
      "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注",
      "2026-12-10 12:15:00,商户消费,瑞幸咖啡,生椰拿铁,支出,¥18.50,零钱,支付成功,1001,2001,/",
      "2026-12-11 09:00:00,转账,公司财务,报销补贴,收入,¥300.00,零钱,已收钱,1002,2002,差旅",
      "2026-12-12 18:00:00,零钱通转入,零钱通,转入,/,¥1000.00,招商银行,支付成功,1003,2003,/",
      "2026-12-13 20:00:00,商户消费,某服装店,外套,支出,¥299.00,零钱,已全额退款,1004,2004,/",
    ].join("\n");

    const parsed = parseStatementCsv(sample, "CNY");
    expect(parsed.preset).toBe("wechat");
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.rows[0]).toMatchObject({
      entryDate: "2026-12-10",
      kind: "EXPENSE",
      amountMinor: 1850,
      description: "瑞幸咖啡 · 生椰拿铁",
      selected: true,
    });
    expect(parsed.rows[1]).toMatchObject({
      entryDate: "2026-12-11",
      kind: "INCOME",
      amountMinor: 30000,
      selected: true,
    });
    expect(parsed.rows[2]).toMatchObject({
      kind: "TRANSFER",
      selected: false,
      skipReason: "neutral",
    });
    expect(parsed.rows[3]).toMatchObject({
      selected: false,
      skipReason: "closed_or_refunded",
    });
  });

  test("parses Alipay CSV and guesses categories + duplicate counts cleanly", () => {
    const sample = [
      "支付宝交易记录明细查询",
      "------------------------------------------------------------------------------------",
      "交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注",
      "2026-12-15 08:30:11,交通出行,上海地铁,metro,地铁乘车,支出,5.00,余额宝,交易成功,a1,b1,",
      "2026-12-15 08:35:00,交通出行,上海地铁,metro,地铁乘车,支出,5.00,余额宝,交易成功,a2,b2,",
      "2026-12-16 10:00:00,转账红包,余额宝,yeb,余额宝转入,不计收支,500.00,招行卡,交易成功,a3,b3,",
    ].join("\n");

    const parsed = parseStatementCsv(sample, "CNY");
    expect(parsed.preset).toBe("alipay");
    expect(parsed.rows).toHaveLength(3);

    const categories = [
      { id: "c-food", name: "餐饮美食" },
      { id: "c-trans", name: "交通出行" },
    ];
    expect(guessCategoryAccountId(parsed.rows[0]!, categories, "c-food")).toBe("c-trans");

    // Existing ledger already has ONE 5.00 expense on 2026-12-15 -> only first row flagged duplicate
    const marked = markDuplicateImportRows(parsed.rows, [
      { entryDate: "2026-12-15", intentType: "EXPENSE", amountMinor: 500 },
    ]);
    expect(marked[0]!.possibleDuplicate).toBe(true);
    expect(marked[0]!.selected).toBe(false);
    expect(marked[1]!.possibleDuplicate).toBeUndefined();
    expect(marked[1]!.selected).toBe(true);
    expect(marked[2]!.selected).toBe(false);
  });

  test("parses generic CSV with signed amounts and UTF-8 BOM decoding", () => {
    const csv = "Date,Description,Amount\n2026-12-20,Coffee shop,-4.50\n2026-12-21,Payroll,2500.00\n";
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(csv)]);
    const decoded = decodeCsvBytes(bytes);
    const parsed = parseStatementCsv(decoded, "USD");
    expect(parsed.preset).toBe("generic");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({ entryDate: "2026-12-20", kind: "EXPENSE", amountMinor: 450 });
    expect(parsed.rows[1]).toMatchObject({ entryDate: "2026-12-21", kind: "INCOME", amountMinor: 250000 });
  });
});
