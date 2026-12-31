import { eq } from "drizzle-orm";
import type { DB } from "./db/types";
import { accounts, exchangeRates } from "./db/schema";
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
 * Populates a fresh in-memory Demo ledger with 100% synthetic sample data
 * modeled around a typical Chinese household (default CNY) or an equivalent
 * international household (USD preset), showcasing multi-currency pockets,
 * Global base-currency card settlement, month-start fixed-asset depreciation,
 * recurring subscriptions with multi-month amortization, FIRE runway, and sinking funds.
 */
export function seedDemoLedger(db: DB, asOfDate: string = ledgerDate(), baseCurrency: "CNY" | "USD" = "CNY") {
  const usd = baseCurrency === "USD";
  const txt = (zh: string, en: string) => (usd ? en : zh);

  seedDefaultAccounts(db);
  updateUserSettings(db, { baseCurrency });

  if (!usd) {
    const localizedAccounts: [string, string][] = [
      ["cash", "家庭现金"],
      ["checking", "招行工资卡"],
      ["saving", "余额宝备用金"],
      ["receivable", "家庭应收款"],
      ["investment", "沪深300 & 红利定投"],
      ["credit", "日常信用卡"],
    ];
    for (const [id, name] of localizedAccounts) {
      db.update(accounts).set({ name }).where(eq(accounts.id, id)).run();
    }
  }

  const curMonth = asOfDate.slice(0, 7);
  const startMonth = shiftYm(curMonth, -5);

  const startDate = `${startMonth}-01`;
  const m1 = shiftYm(startMonth, 1);
  const m2 = shiftYm(startMonth, 2);
  const m3 = shiftYm(startMonth, 3);
  const m4 = shiftYm(startMonth, 4);

  const foreignPocket1 = usd
    ? { id: "demo-eur-pocket", name: "EUR Travel Pocket", currency: "EUR", openingMinor: 380_000, fxRate: 1.083 }
    : { id: "demo-usd-pocket", name: "美元海淘零钱包", currency: "USD", openingMinor: 420_000, fxRate: 7.22 };

  db.insert(accounts)
    .values([
      {
        id: "demo-mortgage",
        name: txt("住房公积金与商贷", "Home Mortgage"),
        rootType: roots.LOAN,
        subtype: "LOAN",
        currency: baseCurrency,
        includeInLiquid: false,
      },
      {
        id: "demo-cd-locked",
        name: txt("三年期大额存单（锁定期）", "3Y Term Deposit (Locked)"),
        rootType: roots.SAVING,
        subtype: "SAVING",
        currency: baseCurrency,
        includeInLiquid: false,
      },
      {
        id: "demo-visa-global",
        name: txt("招行全币种白金卡", "Family Global Visa"),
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
        walletGroup: txt("家庭外币旅行袋", "Family Travel Wallet"),
      },
      {
        id: "demo-jpy-pocket",
        name: txt("日元亲子游旅行袋", "JPY Travel Pocket"),
        rootType: roots.SAVING,
        subtype: "SAVING",
        currency: "JPY",
        includeInLiquid: true,
        walletGroup: txt("家庭外币旅行袋", "Family Travel Wallet"),
      },
    ])
    .onConflictDoNothing({ target: accounts.id })
    .run();

  const cardSpendDate = dateInMonth(curMonth, Math.min(Number(asOfDate.slice(8, 10)), 12), asOfDate);
  cacheDemoRates(db, [startDate, `${m1}-15`, `${m2}-20`, `${m3}-10`, `${m4}-15`, cardSpendDate, asOfDate], baseCurrency);

  const amt = (cnyMinor: number, usdMinor: number) => (usd ? usdMinor : cnyMinor);

  // 1. 家庭期初资产（5 个月前）
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt("期初余额 · 住房公积金与商贷", "Opening balance · Home Mortgage"),
    accountId: "demo-mortgage",
    amountMinor: amt(125_000_000, 31_000_000),
  });
  const home = postIntent(db, {
    type: "OPENING",
    kind: "ASSET",
    entryDate: startDate,
    openingMonth: startMonth,
    description: txt("期初房产建账 · 自住房（三居室）", "Opening property · Primary Residence"),
    asset: {
      name: txt("自住房（三居室）", "Primary Residence (Home)"),
      purchaseDate: `${shiftYm(startMonth, -24)}-15`,
      purchasePriceMinor: amt(280_000_000, 52_000_000),
      deprMethod: "MARKET_VALUED",
      usefulLifeMonths: 1,
      salvageValueMinor: 0,
    },
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt("期初余额 · 招行工资卡", "Opening balance · Family Checking"),
    accountId: "checking",
    amountMinor: amt(6_800_000, 1_250_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt("期初余额 · 余额宝备用金", "Opening balance · Emergency Saving"),
    accountId: "saving",
    amountMinor: amt(18_500_000, 3_200_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt("期初余额 · 三年期大额存单", "Opening balance · 3Y Term Deposit"),
    accountId: "demo-cd-locked",
    amountMinor: amt(20_000_000, 2_500_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt("期初余额 · 沪深300 & 红利定投", "Opening balance · Index ETF Portfolio"),
    accountId: "investment",
    amountMinor: amt(32_000_000, 5_800_000),
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt(`期初余额 · ${foreignPocket1.name}`, `Opening balance · ${foreignPocket1.name}`),
    accountId: foreignPocket1.id,
    amountMinor: foreignPocket1.openingMinor,
    fxRate: foreignPocket1.fxRate,
  });
  postIntent(db, {
    type: "OPENING",
    kind: "ACCOUNT",
    entryDate: startDate,
    description: txt("期初余额 · 日元亲子游旅行袋", "Opening balance · JPY Travel Pocket"),
    accountId: "demo-jpy-pocket",
    amountMinor: 160_000, // ¥160,000 JPY (0 decimals)
    fxRate: usd ? 0.00672 : 0.0485,
  });

  // 2. 近 6 个月双职工家庭常态收支与定投
  const months = [startMonth, m1, m2, m3, m4, curMonth];
  const groceriesCurve = usd
    ? [62_000, 68_000, 59_000, 71_000, 64_000, 54_000]
    : [325_000, 358_000, 312_000, 376_000, 342_000, 286_000];
  const lifestyleCurve = usd
    ? [28_000, 33_000, 25_000, 36_000, 30_000, 22_000]
    : [132_000, 156_000, 118_000, 164_000, 138_000, 102_000];
  const leisureCurve = usd
    ? [24_000, 29_000, 21_000, 32_000, 26_000, 18_000]
    : [96_000, 118_000, 88_000, 132_000, 108_000, 78_000];

  months.forEach((ym, idx) => {
    const isCurrent = ym === curMonth;
    const todayDay = Number(asOfDate.slice(8, 10));

    // 房贷月供拆分：本金偿还（转账冲减房贷负债）+ 利息与物业水电燃气（日常支出）
    if (!isCurrent || todayDay >= 1) {
      postIntent(db, {
        type: "TRANSFER",
        entryDate: dateInMonth(ym, 3, asOfDate),
        description: txt("房贷月供 · 本金偿还", "Mortgage principal repayment"),
        fromAccountId: "checking",
        toAccountId: "demo-mortgage",
        amountMinor: amt(420_000, 115_000),
      });
      postIntent(db, {
        type: "EXPENSE",
        entryDate: dateInMonth(ym, 3, asOfDate),
        description: txt("房贷利息与物业水电燃气", "Mortgage interest, HOA & utilities"),
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        amountMinor: amt(260_000, 120_000),
      });
    }

    // 双职工月度工资入账
    postIntent(db, {
      type: "INCOME",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 10) : 10, asOfDate),
      description: txt("双职工家庭月度工资", "Household monthly salary"),
      receiptAccountId: "checking",
      incomeAccountId: "income",
      amountMinor: amt(2_800_000, 860_000),
    });

    // 买菜做饭、生鲜与商超日用
    postIntent(db, {
      type: "EXPENSE",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 14) : 14, asOfDate),
      description: txt("买菜做饭、生鲜与商超日用", "Groceries, produce & household supplies"),
      paymentAccountId: "checking",
      expenseAccountId: "expense-01",
      amountMinor: groceriesCurve[idx]!,
    });

    // 家庭通勤、油费地铁与日用百货
    postIntent(db, {
      type: "EXPENSE",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 18) : 18, asOfDate),
      description: txt("油费充电、地铁通勤与日用百货", "Fuel, transit & daily essentials"),
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-02",
      amountMinor: lifestyleCurve[idx]!,
    });

    // 全家健康与常备药
    if (!isCurrent || todayDay >= 8) {
      postIntent(db, {
        type: "EXPENSE",
        entryDate: dateInMonth(ym, 8, asOfDate),
        description: txt("全家常备药、健身与体检", "Family health, pharmacy & gym"),
        paymentAccountId: "checking",
        expenseAccountId: "expense-03",
        amountMinor: amt(45_000, 12_000),
      });
    }

    // 周末聚餐与亲子活动
    postIntent(db, {
      type: "EXPENSE",
      entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 22) : 22, asOfDate),
      description: txt("周末家庭聚餐与亲子出游", "Weekend family dining & outings"),
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-04",
      amountMinor: leisureCurve[idx]!,
    });

    // 孩子兴趣班与家庭学习
    if (idx % 2 === 0) {
      postIntent(db, {
        type: "EXPENSE",
        entryDate: dateInMonth(ym, isCurrent ? Math.min(todayDay, 16) : 16, asOfDate),
        description: txt("孩子兴趣班与家庭购书", "Kids activities & family books"),
        paymentAccountId: "checking",
        expenseAccountId: "expense-05",
        amountMinor: amt(120_000, 22_000),
      });
    }

    // 每月指数基金定投 + 信用卡全额自动还款
    if (!isCurrent) {
      postIntent(db, {
        type: "TRANSFER",
        entryDate: dateInMonth(ym, 25, asOfDate),
        description: txt("月度指数基金定投", "Monthly Index ETF DCA"),
        fromAccountId: "checking",
        toAccountId: "investment",
        amountMinor: amt(800_000, 200_000),
      });
      postIntent(db, {
        type: "TRANSFER",
        entryDate: dateInMonth(ym, 27, asOfDate),
        description: txt("招行白金卡自动还款", "Family Visa autopay"),
        fromAccountId: "checking",
        toAccountId: "demo-visa-global",
        amountMinor: lifestyleCurve[idx]! + leisureCurve[idx]!,
      });
    }
  });

  // 3. 偶发专项大额支出（不挤占当月日常预算）
  postIntent(db, {
    type: "EXPENSE",
    entryDate: dateInMonth(m3, 19, asOfDate),
    description: txt("国庆全家旅游机票与酒店", "Family holiday flights & hotel"),
    paymentAccountId: "checking",
    expenseAccountId: "expense-04",
    amountMinor: amt(980_000, 185_000),
    excludeFromBudget: true,
    tags: ["travel", "one-off"],
  });

  // 4. 本月未出账单的外币海淘暂估消费（访客可点「账单结算」体验汇率差额平账）
  postIntent(db, {
    type: "EXPENSE",
    entryDate: cardSpendDate,
    description: txt("海淘全家保健品与母婴用品（USD）", "International family order (EUR)"),
    paymentAccountId: "demo-visa-global",
    expenseAccountId: "expense-02",
    spentCurrency: usd ? "EUR" : "USD",
    spentAmountMinor: usd ? 14_500 : 12_800,
  });

  // 5. 两件家庭固定资产（覆盖直线折旧 + SYD 加速折旧）
  const washer = postIntent(db, {
    type: "ASSET_BUY",
    entryDate: dateInMonth(startMonth, 12, asOfDate),
    description: txt("购置博世洗烘一体套装", "Bosch Washer & Dryer Set"),
    paymentAccountId: "saving",
    amountMinor: amt(1_199_900, 219_900),
    asset: {
      name: txt("家用洗烘一体套装", "Washer & Dryer Set"),
      deprMethod: "STRAIGHT_LINE",
      usefulLifeMonths: 60,
      salvageValueMinor: amt(100_000, 20_000),
    },
  });

  postIntent(db, {
    type: "ASSET_BUY",
    entryDate: dateInMonth(m2, 9, asOfDate),
    description: txt("购置家庭主力本 MacBook Air 15\"", "MacBook Air 15\" (Family)"),
    paymentAccountId: "checking",
    amountMinor: amt(1_049_900, 149_900),
    asset: {
      name: txt("MacBook Air 15\"", "MacBook Air 15\""),
      deprMethod: "SYD",
      usefulLifeMonths: 36,
      salvageValueMinor: amt(200_000, 30_000),
    },
  });

  // 补齐截至当月月初的固定资产折旧（按市价估值的房产自动跳过）
  processDepreciation(db, curMonth, false);

  // 房产市价校准（按小区近期成交均价调整账面净值，不干扰现金流与月度消费预算）
  if (home.assetId) {
    postIntent(db, {
      type: "ASSET_REVALUE",
      entryDate: dateInMonth(m3, 20, asOfDate),
      description: txt("二手房小区成交均价校准", "Neighborhood comparable sale valuation"),
      assetId: home.assetId,
      targetMarketValueMinor: amt(268_000_000, 53_500_000),
    });
  }

  // 6. 投资组合市值重估（与现金流隔离）
  postIntent(db, {
    type: "INVEST_REVALUE",
    entryDate: dateInMonth(m2, 28, asOfDate),
    description: txt("季度定投组合市值重估", "Quarterly ETF mark-to-market"),
    accountId: "investment",
    targetMarketValueMinor: amt(35_800_000, 6_450_000),
  });
  postIntent(db, {
    type: "INVEST_REVALUE",
    entryDate: dateInMonth(m4, 28, asOfDate),
    description: txt("月末定投组合市值重估", "Month-end ETF valuation"),
    accountId: "investment",
    targetMarketValueMinor: amt(38_600_000, 7_020_000),
  });

  // 7. 家庭月度预算、FIRE 安全垫与消费储蓄罐
  updateUserSettings(db, {
    monthlyBudgetMinor: amt(1_050_000, 320_000),
    defaultPaymentAccountId: "checking",
    defaultDepreciationMethod: "STRAIGHT_LINE",
  });

  updateFirePlan(db, {
    expenseMode: "AUTO_ACCRUAL",
    includeExtraordinaryInAuto: false,
    swrBps: 400,
    expectedRealReturnBps: 420,
    savingsMode: "AUTO_12M",
    deductSinkingFunds: true,
    currentAge: 32,
    coastTargetAge: 50,
    leanFactorBps: 7500,
  });

  createGoal(
    db,
    {
      name: txt("家电换新基金（洗烘套装）", "Appliance Replacement Fund"),
      kind: "ASSET_PURCHASE",
      targetMinor: amt(1_200_000, 220_000),
      targetDate: `${shiftYm(curMonth, 36)}-01`,
      sourceAssetId: washer.assetId,
      initialAllocationMinor: amt(240_000, 45_000),
      initialAllocationDate: dateInMonth(m4, 20, asOfDate),
      notes: txt("绑定在役洗烘套装，随折旧进度同步备齐换新预算", "Tracks wear & tear on home washer/dryer set"),
    },
    asOfDate,
  );

  createGoal(
    db,
    {
      name: txt("春节返乡与全家出游基金", "Annual Family Holiday Fund"),
      kind: "EXPENSE",
      targetMinor: amt(2_000_000, 380_000),
      targetDate: `${shiftYm(curMonth, 6)}-15`,
      initialAllocationMinor: amt(1_150_000, 210_000),
      initialAllocationDate: dateInMonth(m4, 25, asOfDate),
      notes: txt("往返机票、年货礼金与全家短途旅行", "Flights, family gifts & holiday trip"),
    },
    asOfDate,
  );

  // 8. 中国家庭常见周期订阅（年付/季付月均摊销 + 月付自动入账 + 刚需/非刚需）
  const addDays = (iso: string, days: number) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  createSubscription(
    db,
    {
      name: txt("家庭千兆宽带与固话（年付）", "Home Fiber Internet (Annual)"),
      amountMinor: amt(120_000, 72_000),
      currency: baseCurrency,
      billingCycle: "YEARLY",
      nextBillingDate: addDays(asOfDate, 14),
      paymentAccountId: "checking",
      expenseAccountId: "expense-01",
      autoPost: false,
      isEssential: true,
      status: "ACTIVE",
      notes: txt("年付现金流不挤占扣款月预算，按月均等额摊入日常预算", "Annual bill amortized evenly across monthly budget"),
    },
    asOfDate,
  );
  createSubscription(
    db,
    {
      name: txt("视频与音乐家庭会员（季付）", "Family Streaming & Music (Quarterly)"),
      amountMinor: amt(18_000, 6_000),
      currency: baseCurrency,
      billingCycle: "QUARTERLY",
      nextBillingDate: asOfDate,
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-04",
      autoPost: false,
      isEssential: false,
      status: "ACTIVE",
      notes: txt("今日到期 — 可点击「立即入账」体验季付摊销", "Due today — try clicking Charge now"),
    },
    asOfDate,
  );
  createSubscription(
    db,
    {
      name: txt("iCloud+ 2TB 家庭相册云备份", "iCloud+ 2TB Family Backup"),
      amountMinor: amt(6_800, 999),
      currency: baseCurrency,
      billingCycle: "MONTHLY",
      nextBillingDate: addDays(asOfDate, 6),
      paymentAccountId: "checking",
      expenseAccountId: "expense-01",
      autoPost: true,
      isEssential: true,
      status: "ACTIVE",
      notes: txt("全家手机照片与设备自动备份", "Automatic family photo & device backup"),
    },
    asOfDate,
  );
  createSubscription(
    db,
    {
      name: txt("京东Plus + 88VIP 家庭购物会员（年付）", "Warehouse Club Family Membership (Annual)"),
      amountMinor: amt(24_000, 13_000),
      currency: baseCurrency,
      billingCycle: "YEARLY",
      nextBillingDate: addDays(asOfDate, 45),
      paymentAccountId: "demo-visa-global",
      expenseAccountId: "expense-02",
      autoPost: false,
      isEssential: false,
      status: "ACTIVE",
      notes: txt("日常商超配送与家庭购物权益", "Household grocery delivery & club perks"),
    },
    asOfDate,
  );
}
