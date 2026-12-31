import type { DB } from "./db/types";
import { accounts, appSettings, exchangeRates } from "./db/schema";
import { processDepreciation } from "./engine/depreciation";
import { ledgerDate, monthNumber, monthText } from "./engine/domain";
import { updateFirePlan } from "./engine/fire";
import { createGoal } from "./engine/goals";
import { postIntent } from "./engine/intents";
import { roots, seedDefaultAccounts } from "./engine/seed";
import { createSubscription } from "./engine/subscriptions";
import { updateUserSettings } from "./queries";

function shiftYm(ym: string, deltaMonths: number): string {
  return monthText(monthNumber(ym) + deltaMonths);
}

function dateInMonth(ym: string, day: number, maxDate: string): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clampedDay = Math.min(Math.max(1, day), lastDay);
  const candidate = `${ym}-${String(clampedDay).padStart(2, "0")}`;
  return candidate > maxDate ? maxDate : candidate;
}

const DEMO_RATES_CNY: Record<string, number> = {
  USD: 7.22,
  EUR: 7.82,
  JPY: 0.0485,
  THB: 0.212,
  SGD: 5.38,
  HKD: 0.928,
  GBP: 9.15,
};

const DEMO_RATES_USD: Record<string, number> = {
  CNY: 0.1385,
  EUR: 1.083,
  JPY: 0.00672,
  THB: 0.0294,
  SGD: 0.745,
  HKD: 0.1285,
  GBP: 1.267,
};

function cacheDemoRates(db: DB, dates: string[], baseCurrency: "CNY" | "USD") {
  const rateTable = baseCurrency === "USD" ? DEMO_RATES_USD : DEMO_RATES_CNY;
  const rows: { date: string; fromCurrency: string; toCurrency: string; rate: number }[] = [];
  for (const date of new Set(dates)) {
    rows.push({ date, fromCurrency: baseCurrency, toCurrency: baseCurrency, rate: 1 });
    for (const [fromCurrency, rate] of Object.entries(rateTable)) {
      rows.push({ date, fromCurrency, toCurrency: baseCurrency, rate });
    }
  }
  if (rows.length > 0) {
    db.insert(exchangeRates).values(rows).onConflictDoNothing().run();
  }
}

/**
 * Populates a fresh Topaz ledger with ~6 months of realistic personal finance data
 * (multi-currency pockets, Global base-currency credit card with an unsettled foreign spend,
 * SYD + Straight-Line fixed assets with depreciation history, investment revaluation,
 * FIRE plan, and asset-linked sinking funds).
 */
export function seedDemoLedger(db: DB, asOfDate: string = ledgerDate(), baseCurrency: "CNY" | "USD" = "CNY") {
  const usd = baseCurrency === "USD";
  seedDefaultAccounts(db);
  updateUserSettings(db, { baseCurrency });

  const curMonth = asOfDate.slice(0, 7);
  const startMonth = shiftYm(curMonth, -5);

  const startDate = `${startMonth}-01`;
  const m1 = shiftYm(startMonth, 1);
  const m2 = shiftYm(startMonth, 2);
  const m3 = shiftYm(startMonth, 3);
  const m4 = shiftYm(startMonth, 4);

  // Add realistic custom accounts showcasing Topaz's multi-currency, locked savings & global card features
  const foreignPocket1 = usd
    ? { id: "demo-eur-pocket", name: "EUR Savings", currency: "EUR", openingMinor: 420_000, fxRate: 1.083 }
    : { id: "demo-usd-pocket", name: "USD Savings", currency: "USD", openingMinor: 650_000, fxRate: 7.22 };

  db.insert(accounts)
    .values([
      {
        id: "demo-cd-locked",
        name: "3Y Term Deposit (Locked)",
        rootType: roots.SAVING,
        subtype: "SAVING",
        currency: baseCurrency,
        includeInLiquid: false,
      },
      {
        id: "demo-visa-global",
        name: "Visa Global",
        rootType: roots.CREDIT,
        subtype: "CREDIT",
        currency: baseCurrency,
        includeInLiquid: true,
        cardTemplate: "GLOBAL_BASE",
        fxMarkupBps: 150,
      },
      {
        id: foreignPocket1.id,
        name: foreignPocket1.name,
        rootType: roots.SAVING,
        subtype: "SAVING",
        currency: foreignPocket1.currency,
        includeInLiquid: true,
        walletGroup: "Global Wallet",
      },
      {
        id: "demo-jpy-pocket",
        name: "JPY Travel",
        rootType: roots.SAVING,
        subtype: "SAVING",
        currency: "JPY",
        includeInLiquid: true,
        walletGroup: "Global Wallet",
      },
    ])
    .onConflictDoNothing({ target: accounts.id })
    .run();

  const cardSpendDate = dateInMonth(curMonth, Math.min(Number(asOfDate.slice(8, 10)), 12), asOfDate);
  cacheDemoRates(db, [startDate, `${m1}-15`, `${m2}-20`, `${m3}-10`, `${m4}-15`, cardSpendDate, asOfDate], baseCurrency);

  // Scale helper: CNY values or realistic USD equivalents
  const amt = (cnyMinor: number, usdMinor: number) => (usd ? usdMinor : cnyMinor);

  // 1. Opening balances 5 months ago
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: "Opening balance · Checking",
    accountId: "checking",
    amountMinor: amt(8_600_000, 1_450_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: "Opening balance · High-Yield Saving",
    accountId: "saving",
    amountMinor: amt(24_000_000, 3_600_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: "Opening balance · 3Y Term Deposit",
    accountId: "demo-cd-locked",
    amountMinor: amt(12_000_000, 1_800_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: "Opening balance · Index ETF Portfolio",
    accountId: "investment",
    amountMinor: amt(38_000_000, 6_400_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: `Opening balance · ${foreignPocket1.name}`,
    accountId: foreignPocket1.id,
    amountMinor: foreignPocket1.openingMinor,
    fxRate: foreignPocket1.fxRate,
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: "Opening balance · JPY Travel",
    accountId: "demo-jpy-pocket",
    amountMinor: 180_000, // ¥180,000 JPY (0 decimals)
    fxRate: usd ? 0.00672 : 0.0485,
  });

  // 2. Recurring monthly salary, living expenses, and savings transfers across the trailing 6 months
  const months = [startMonth, m1, m2, m3, m4, curMonth];
  const groceriesCurve = usd
    ? [46_000, 51_000, 44_000, 54_000, 48_000, 39_000]
    : [195_000, 212_000, 188_000, 226_000, 204_000, 168_000];
  const lifestyleCurve = usd
    ? [24_000, 29_000, 21_000, 32_000, 26_000, 19_000]
    : [98_000, 118_000, 86_000, 134_000, 105_000, 74_000];
  const leisureCurve = usd
    ? [18_000, 22_000, 15_000, 25_000, 20_000, 14_000]
    : [62_000, 78_000, 54_000, 82_000, 69_000, 48_000];

  months.forEach((ym, idx) => {
    const isCurrent = ym === curMonth;
    const todayDay = Number(asOfDate.slice(8, 10));

    // Rent on the 3rd
    if (!isCurrent || todayDay >= 1) {
      postIntent(db, {
        type: "EXPENSE",
        entryDate: dateInMonth(ym, 3, asOfDate),
        description: "Apartment rent & utilities",
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        amountMinor: amt(420_000, 185_000),
      });
    }

    // Monthly Salary on the 10th (always post at least on day 1 if early in current month so overview looks alive)
    postIntent(db, {
      type: "INCOME",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 10) : 10, asOfDate),
      description: "Monthly salary",
      receiptAccountId: "checking",
      incomeAccountId: "income",
      amountMinor: amt(2_850_000, 720_000),
    });

    // Groceries & dining
    postIntent(db, {
      type: "EXPENSE",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 14) : 14, asOfDate),
      description: "Groceries & fresh produce",
      paymentAccountId: "checking",
      expenseAccountId: "expense-01",
      amountMinor: groceriesCurve[idx]!,
    });

    // Lifestyle & transport
    postIntent(db, {
      type: "EXPENSE",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 18) : 18, asOfDate),
      description: "Metro, coffee & daily essentials",
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-02",
      amountMinor: lifestyleCurve[idx]!,
    });

    // Health & gym
    if (!isCurrent || todayDay >= 8) {
      postIntent(db, {
        type: "EXPENSE",
        entryDate: dateInMonth(ym, 8, asOfDate),
        description: "Gym membership & checkup",
        paymentAccountId: "checking",
        expenseAccountId: "expense-03",
        amountMinor: amt(39_900, 9_500),
      });
    }

    // Leisure
    postIntent(db, {
      type: "EXPENSE",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 22) : 22, asOfDate),
      description: "Weekend dining & cinema",
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-04",
      amountMinor: leisureCurve[idx]!,
    });

    // Growth / books
    if (idx % 2 === 0) {
      postIntent(db, {
        type: "EXPENSE",
        entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 16) : 16, asOfDate),
        description: "Technical books & online course",
        paymentAccountId: "checking",
        expenseAccountId: "expense-05",
        amountMinor: amt(28_000, 6_500),
      });
    }

    // Monthly ETF investment contribution & card payoff on past months
    if (!isCurrent) {
      postIntent(db, {
        type: "TRANSFER",
        entryDate: dateInMonth(ym, 25, asOfDate),
        description: "Monthly Index ETF DCA",
        fromAccountId: "checking",
        toAccountId: "investment",
        amountMinor: amt(1_000_000, 220_000),
      });
      postIntent(db, {
        type: "TRANSFER",
        entryDate: dateInMonth(ym, 27, asOfDate),
        description: "Visa Global autopay",
        fromAccountId: "checking",
        toAccountId: "demo-visa-global",
        amountMinor: lifestyleCurve[idx]! + leisureCurve[idx]!,
      });
    }
  });

  // 3. One-off extraordinary travel expense (excluded from monthly budget!)
  postIntent(db, {
    type: "EXPENSE",
    entryDate: dateInMonth(m3, 19, asOfDate),
    description: "Kyoto autumn flights & ryokan",
    paymentAccountId: "checking",
    expenseAccountId: "expense-04",
    amountMinor: amt(680_000, 145_000),
    excludeFromBudget: true,
    tags: ["travel", "one-off"],
  });

  // 4. Unsettled foreign-currency credit card spend in current month (visitors can click "Settle"!)
  postIntent(db, {
    type: "EXPENSE",
    entryDate: cardSpendDate,
    description: usd ? "European Rail & Cloud Pass (EUR)" : "Cloud & AI Subscriptions (USD)",
    paymentAccountId: "demo-visa-global",
    expenseAccountId: "expense-05",
    spentCurrency: usd ? "EUR" : "USD",
    spentAmountMinor: usd ? 11_500 : 8_900,
  });

  // 5. Two Fixed Assets with SYD + Straight-Line depreciation
  const laptop = postIntent(db, {
    type: "ASSET_BUY",
    entryDate: dateInMonth(startMonth, 12, asOfDate),
    description: "MacBook Pro 14\" M4",
    paymentAccountId: "checking",
    amountMinor: amt(1_599_900, 219_900),
    asset: {
      name: "MacBook Pro 14\"",
      deprMethod: "SYD",
      usefulLifeMonths: 36,
      salvageValueMinor: amt(250_000, 35_000),
    },
  });

  postIntent(db, {
    type: "ASSET_BUY",
    entryDate: dateInMonth(m2, 9, asOfDate),
    description: "Sony A7C II + 35mm Lens",
    paymentAccountId: "saving",
    amountMinor: amt(1_380_000, 249_900),
    asset: {
      name: "Sony A7C II",
      deprMethod: "STRAIGHT_LINE",
      usefulLifeMonths: 48,
      salvageValueMinor: amt(300_000, 50_000),
    },
  });

  // Catch up month-start depreciation through current month
  processDepreciation(db, curMonth, false);

  // 6. Investment market value revaluations (isolated from cashflow)
  postIntent(db, {
    type: "INVEST_REVALUE",
    entryDate: dateInMonth(m2, 28, asOfDate),
    description: "Quarterly ETF mark-to-market",
    accountId: "investment",
    targetMarketValueMinor: amt(42_600_000, 7_280_000),
  });
  postIntent(db, {
    type: "INVEST_REVALUE",
    entryDate: dateInMonth(m4, 28, asOfDate),
    description: "Month-end ETF valuation",
    accountId: "investment",
    targetMarketValueMinor: amt(45_800_000, 7_920_000),
  });

  // 7. User Settings + FIRE Retirement Plan + Sinking Funds
  updateUserSettings(db, {
    monthlyBudgetMinor: amt(850_000, 320_000),
    defaultPaymentAccountId: "checking",
    defaultDepreciationMethod: "SYD",
  });

  updateFirePlan(db, {
    expenseMode: "AUTO_ACCRUAL",
    includeExtraordinaryInAuto: false,
    swrBps: 400,
    expectedRealReturnBps: 450,
    savingsMode: "AUTO_12M",
    deductSinkingFunds: true,
    currentAge: 28,
    coastTargetAge: 45,
    leanFactorBps: 7500,
  });

  createGoal(
    db,
    {
      name: "Next MacBook Upgrade",
      kind: "ASSET_PURCHASE",
      targetMinor: amt(1_600_000, 220_000),
      targetDate: `${shiftYm(curMonth, 24)}-01`,
      sourceAssetId: laptop.assetId,
      initialAllocationMinor: amt(380_000, 55_000),
      initialAllocationDate: dateInMonth(m4, 20, asOfDate),
      notes: "Tracks wear & tear on current MacBook Pro 14\"",
    },
    asOfDate,
  );

  createGoal(
    db,
    {
      name: "Hokkaido Winter Trip",
      kind: "EXPENSE",
      targetMinor: amt(1_800_000, 350_000),
      targetDate: `${shiftYm(curMonth, 8)}-15`,
      initialAllocationMinor: amt(950_000, 180_000),
      initialAllocationDate: dateInMonth(m4, 25, asOfDate),
      notes: "Flights, ski pass & hot springs",
    },
    asOfDate,
  );

  // 8. Recurring Subscriptions (mix of monthly + amortized yearly + essential vs discretionary)
  const addDays = (iso: string, days: number) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  createSubscription(
    db,
    {
      name: "Cloud VPS Server (Yearly)",
      amountMinor: amt(60_000, 8_400),
      currency: baseCurrency,
      billingCycle: "YEARLY",
      nextBillingDate: addDays(asOfDate, 12),
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-05",
      autoPost: false,
      isEssential: true,
      status: "ACTIVE",
      notes: "Annual renewal amortized across monthly daily budget",
    },
    asOfDate,
  );
  createSubscription(
    db,
    {
      name: "AI Coding Assistant Pro",
      amountMinor: 2_000,
      currency: "USD",
      billingCycle: "MONTHLY",
      nextBillingDate: asOfDate,
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-05",
      autoPost: false,
      isEssential: false,
      status: "ACTIVE",
      notes: "Due today — try clicking Charge now",
    },
    asOfDate,
  );
  createSubscription(
    db,
    {
      name: "iCloud+ 2TB Storage",
      amountMinor: amt(6_800, 999),
      currency: baseCurrency,
      billingCycle: "MONTHLY",
      nextBillingDate: addDays(asOfDate, 6),
      paymentAccountId: "checking",
      expenseAccountId: "expense-01",
      autoPost: true,
      isEssential: true,
      status: "ACTIVE",
      notes: "Family photo & device backup",
    },
    asOfDate,
  );
  createSubscription(
    db,
    {
      name: "Streaming & Music Bundle",
      amountMinor: amt(24_000, 3_600),
      currency: baseCurrency,
      billingCycle: "QUARTERLY",
      nextBillingDate: addDays(asOfDate, 28),
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-04",
      autoPost: false,
      isEssential: false,
      status: "ACTIVE",
      notes: "Discretionary entertainment bundle",
    },
    asOfDate,
  );
}
