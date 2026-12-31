import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { seedDemoLedger } from "../src/demo-seed";
import { accounts, exchangeRates } from "../src/db/schema";
import { getBaseCurrency } from "../src/engine/domain";
import { seedDefaultAccounts } from "../src/engine/seed";

let cleanup: (() => void)[] = [];

function createTestEnv(initialBase?: string) {
  const prevEnv = process.env.TOPAZ_BASE_CURRENCY;
  if (initialBase) process.env.TOPAZ_BASE_CURRENCY = initialBase;
  else delete process.env.TOPAZ_BASE_CURRENCY;

  const db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  const app = createApp(db);

  cleanup.push(() => {
    db.$client.close();
    if (prevEnv === undefined) delete process.env.TOPAZ_BASE_CURRENCY;
    else process.env.TOPAZ_BASE_CURRENCY = prevEnv;
  });

  const post = (url: string, body: unknown, method = "POST") =>
    app.request(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return { db, app, post };
}

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

describe("v0.4.0: configurable base currency (USD, JPY 0-decimal, locking, demo)", () => {
  test("empty ledger can switch baseCurrency to USD, locks after first entry, and supports GLOBAL_BASE + FX settlement", async () => {
    const { db, app, post } = createTestEnv();
    expect(getBaseCurrency(db)).toBe("CNY");

    // Switch empty ledger to USD
    const switched = await post("/api/settings", { baseCurrency: "USD" }, "PATCH");
    expect(switched.status).toBe(200);
    expect(getBaseCurrency(db)).toBe("USD");

    const acctRows = db.select().from(accounts).all();
    expect(acctRows.every((a) => a.currency === "USD")).toBe(true);

    // Create a GLOBAL_BASE USD credit card with 1.5% markup
    const cardRes = await post("/api/accounts", {
      name: "Chase Sapphire",
      subtype: "CREDIT",
      cardTemplate: "GLOBAL_BASE",
      currency: "USD",
      fxMarkupBps: 150,
    });
    expect(cardRes.status).toBe(201);
    const card = await cardRes.json();
    expect(card.cardTemplate).toBe("GLOBAL_BASE");
    expect(card.currency).toBe("USD");

    // Cache EUR -> USD rate (1 EUR = 1.10 USD)
    db.insert(exchangeRates)
      .values({ date: "2026-05-10", fromCurrency: "EUR", toCurrency: "USD", rate: 1.1 })
      .run();

    // Spend 100.00 EUR on USD card -> 100 * 1.10 * 1.015 = $111.65 (11165 cents)
    const expRes = await post("/api/intents", {
      type: "EXPENSE",
      entryDate: "2026-05-10",
      description: "Paris Hotel",
      paymentAccountId: card.id,
      expenseAccountId: "expense-01",
      spentCurrency: "EUR",
      spentAmountMinor: 10000,
    });
    expect(expRes.status).toBe(201);
    const { entryId } = await expRes.json();

    // Base currency is now locked!
    const lockedRes = await post("/api/settings", { baseCurrency: "EUR" }, "PATCH");
    expect(lockedRes.status).toBe(400);

    const boot = await (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
    expect(boot.settings.baseCurrency).toBe("USD");
    expect(boot.settings.baseCurrencyLocked).toBe(true);
    expect(boot.cashflow.regularSpend).toBe(11165);

    // Settle actual USD statement amount to $112.00
    const settleRes = await post(`/api/entries/${entryId}/settle`, { actualBaseAmountMinor: 11200 });
    expect(settleRes.status).toBe(200);
    const bootAfter = await (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
    expect(bootAfter.cashflow.regularSpend).toBe(11200);

    // Export and restore into a fresh CNY DB preserves USD base currency
    const snapshot = await (await app.request("/api/export")).json();
    expect(snapshot.baseCurrency).toBe("USD");

    const env2 = createTestEnv();
    expect(getBaseCurrency(env2.db)).toBe("CNY");
    const impRes = await env2.post("/api/import", { confirm: true, snapshot });
    expect(impRes.status).toBe(200);
    expect(getBaseCurrency(env2.db)).toBe("USD");
    const boot2 = await (await env2.app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
    expect(boot2.settings.baseCurrency).toBe("USD");
    expect(boot2.cashflow.regularSpend).toBe(11200);
  });

  test("0-decimal base currency (JPY) converts 2-decimal USD accurately and depreciates in whole yen", async () => {
    const { db, app, post } = createTestEnv("JPY");
    expect(getBaseCurrency(db)).toBe("JPY");

    // Create a USD bank account (2 decimals)
    const usdAccRes = await post("/api/accounts", {
      name: "US Checking",
      subtype: "CHECKING",
      cardTemplate: "SINGLE",
      currency: "USD",
    });
    expect(usdAccRes.status).toBe(201);
    const usdAcc = await usdAccRes.json();

    // Opening balance: $100.00 (10000 cents) at 1 USD = 150 JPY -> 15000 JPY (0 decimals!)
    const openRes = await post("/api/intents", {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-05-01",
      description: "USD Opening",
      accountId: usdAcc.id,
      amountMinor: 10000,
      fxRate: 150,
    });
    expect(openRes.status).toBe(201);

    // Buy a 120,000 JPY laptop over 12 months (10,000 JPY/mo)
    const buyRes = await post("/api/intents", {
      type: "ASSET_BUY",
      entryDate: "2026-05-05",
      description: "ThinkPad",
      paymentAccountId: "checking",
      amountMinor: 120000,
      asset: {
        name: "ThinkPad",
        usefulLifeMonths: 12,
        salvageValueMinor: 0,
        deprMethod: "STRAIGHT_LINE",
      },
    });
    expect(buyRes.status).toBe(201);

    const deprRes = await post("/api/assets/run-depreciation", { yearMonth: "2026-05" });
    expect(deprRes.status).toBe(200);

    const boot = await (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
    expect(boot.settings.baseCurrency).toBe("JPY");
    const usdView = boot.accounts.find((a: { id: string }) => a.id === usdAcc.id);
    expect(usdView.origBalanceMinor).toBe(10000);
    expect(usdView.baseBalanceMinor).toBe(15000);
    expect(boot.accrual.depreciation).toBe(10000);
    expect(boot.assets[0].valuation.currentNetValue).toBe(110000);
    expect(boot.balanceSheet.fixedNet).toBe(110000);
  });

  test("seedDemoLedger supports both CNY and USD presets cleanly", () => {
    for (const base of ["CNY", "USD"] as const) {
      const { db } = createTestEnv();
      seedDemoLedger(db, "2026-12-31", base);
      expect(getBaseCurrency(db)).toBe(base);
      const acctRows = db.select().from(accounts).all();
      expect(acctRows.some((a) => a.currency === base)).toBe(true);
    }
  });
});
