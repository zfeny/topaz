import { and, between, desc, eq, inArray, lte, sql } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, fixedAssets, journalEntries, postings, type Account } from "../db/schema";
import { exact, getBaseCurrency, integer, monthNumber, monthText, requireThat, validDate } from "./domain";
import { getAccrualReport, getBalanceSheet, getCashflowReport } from "./reports";

export type BalanceSheetGroupKey =
  | "LIQUID_ASSETS"
  | "CREDIT_LIABILITIES"
  | "LONG_TERM_LIABILITIES"
  | "RESTRICTED_SAVINGS"
  | "INVESTMENT"
  | "RECEIVABLE"
  | "FIXED";

export type PeriodExpenseCategoryNode = {
  accountId: string;
  name: string;
  parentId: string | null;
  regularMinor: number;
  extraordinaryMinor: number;
  totalMinor: number;
  entryCount: number;
  children: Array<{
    accountId: string;
    name: string;
    regularMinor: number;
    extraordinaryMinor: number;
    totalMinor: number;
    entryCount: number;
  }>;
};

export type PeriodReport = {
  period: {
    fromDate: string;
    toDate: string;
    openingAsOfDate: string;
    monthCount: number;
    activeMonthCount: number;
    entryCount: number;
  };
  summary: {
    income: number;
    regularExpense: number;
    extraordinaryExpense: number;
    totalExpense: number;
    capex: number;
    assetDisposeCash: number;
    totalCashOutflow: number;
    netCashflow: number;
    depreciation: number;
    disposalPnl: number;
    accrualNetIncome: number;
    regularSavings: number;
    regularSavingsRate: number | null;
    totalSavings: number;
    totalSavingsRate: number | null;
    openingNetWorth: number;
    closingNetWorth: number;
    netWorthChange: number;
    netWorthChangeRate: number | null;
    avgMonthlyRegularExpense: number;
    liquidRunwayMonths: number | null;
    investableRunwayMonths: number | null;
  };
  bridge: {
    openingNetWorth: number;
    operatingIncome: number;
    regularExpense: number;
    extraordinaryExpense: number;
    investmentRevaluation: number;
    realizedFx: number;
    depreciation: number;
    disposalPnl: number;
    openingAdjustments: number;
    closingNetWorth: number;
  };
  monthly: Array<{
    month: string;
    income: number;
    regularExpense: number;
    extraordinaryExpense: number;
    capex: number;
    depreciation: number;
    netCashflow: number;
    investmentRevaluation: number;
    openingAdjustments: number;
    closingNetWorth: number;
    closingLiquidNetWorth: number;
    closingInvestmentNet: number;
  }>;
  expenseCategories: PeriodExpenseCategoryNode[];
  incomeCategories: Array<{
    accountId: string;
    name: string;
    parentId: string | null;
    amountMinor: number;
    entryCount: number;
  }>;
  topExpenses: Array<{
    entryId: string;
    entryDate: string;
    description: string;
    intentType: "EXPENSE" | "ASSET_BUY";
    excludeFromBudget: boolean;
    categoryName: string;
    amountMinor: number;
  }>;
  balanceSheet: {
    opening: ReturnType<typeof getBalanceSheet>;
    closing: ReturnType<typeof getBalanceSheet>;
    groups: Array<{
      key: BalanceSheetGroupKey;
      openingMinor: number;
      closingMinor: number;
      changeMinor: number;
      accounts: Array<{
        accountId: string;
        name: string;
        subtype: Account["subtype"];
        currency: string;
        walletGroup: string | null;
        includeInLiquid: boolean;
        openingMinor: number;
        closingMinor: number;
        changeMinor: number;
      }>;
    }>;
  };
  fixedAssets: {
    openingNetMinor: number;
    additionsMinor: number;
    depreciationMinor: number;
    disposalNetBookMinor: number;
    disposalProceedsMinor: number;
    disposalPnlMinor: number;
    closingNetMinor: number;
    items: Array<{
      id: string;
      name: string;
      status: string;
      purchaseDate: string;
      purchasePriceMinor: number;
      salvageValueMinor: number;
      bookValueMinor: number;
      periodDepreciationMinor: number;
      deprMethod: string;
      usefulLifeMonths: number;
      disposedDate: string | null;
      disposedProceedsMinor: number | null;
    }>;
  };
};

const byEntry = eq(postings.entryId, journalEntries.id);
const byAccount = eq(postings.accountId, accounts.id);
const sumBase = sql<number>`coalesce(sum(${postings.baseAmount}), 0)`;

function sum(...values: number[]) {
  return exact(values.reduce((acc, n) => acc + BigInt(integer(n)), 0n));
}

function dayBefore(date: string): string {
  const d = new Date(validDate(date) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function balanceGroupFor(account: Pick<Account, "subtype" | "includeInLiquid">): BalanceSheetGroupKey | null {
  switch (account.subtype) {
    case "CASH":
    case "CHECKING":
    case "SAVING":
      return account.includeInLiquid ? "LIQUID_ASSETS" : "RESTRICTED_SAVINGS";
    case "CREDIT":
      return account.includeInLiquid ? "CREDIT_LIABILITIES" : "RESTRICTED_SAVINGS";
    case "LOAN":
      return "LONG_TERM_LIABILITIES";
    case "INVESTMENT":
      return "INVESTMENT";
    case "RECEIVABLE":
      return "RECEIVABLE";
    case "FIXED_ORIG":
    case "FIXED_DEPR":
      return "FIXED";
    default:
      return null;
  }
}

export function getPeriodReport(db: DB, fromDate: string, toDate: string): PeriodReport {
  const from = validDate(fromDate);
  const to = validDate(toDate);
  requireThat(from <= to, "Inverted reporting period");
  const openingAsOf = dayBefore(from);

  return db.transaction((tx) => {
    const cashflow = getCashflowReport(tx, from, to);
    const accrual = getAccrualReport(tx, from, to);
    const openingSheet = getBalanceSheet(tx, openingAsOf);
    const closingSheet = getBalanceSheet(tx, to);

    const allAccounts = tx.select().from(accounts).all();
    const accountById = new Map(allAccounts.map((a) => [a.id, a]));

    const entryCountRow = tx
      .select({ count: sql<number>`count(*)` })
      .from(journalEntries)
      .where(between(journalEntries.entryDate, from, to))
      .get();
    const entryCount = integer(entryCountRow?.count ?? 0);

    // 1. Exact Net Worth Bridge (reconciled to every fen via accounting equation:
    //    Δ(ASSET + LIABILITY) = -Δ(EQUITY + INCOME + EXPENSE))
    const isFxPnlExpr = sql<number>`case when ${accounts.id} = 'fx-pnl' then 1 else 0 end`;
    const bridgeRows = tx
      .select({
        subtype: accounts.subtype,
        isFxPnl: isFxPnlExpr,
        excluded: journalEntries.excludeFromBudget,
        amount: sumBase,
      })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          between(journalEntries.entryDate, from, to),
          inArray(accounts.rootType, ["EQUITY", "INCOME", "EXPENSE"]),
        ),
      )
      .groupBy(accounts.subtype, isFxPnlExpr, journalEntries.excludeFromBudget)
      .all();

    let bridgeIncome = 0;
    let bridgeRegularExpense = 0;
    let bridgeExtraordinaryExpense = 0;
    let bridgeReval = 0;
    let bridgeRealizedFx = 0;
    let bridgeDepr = 0;
    let bridgeDisposalPnl = 0;
    let bridgeOpeningAdj = 0;

    for (const row of bridgeRows) {
      const impact = -integer(row.amount);
      switch (row.subtype) {
        case "OPERATING_INCOME":
          bridgeIncome = sum(bridgeIncome, impact);
          break;
        case "OPERATING_EXPENSE":
          if (row.excluded) bridgeExtraordinaryExpense = sum(bridgeExtraordinaryExpense, impact);
          else bridgeRegularExpense = sum(bridgeRegularExpense, impact);
          break;
        case "UNREALIZED_PNL":
          if (row.isFxPnl) bridgeRealizedFx = sum(bridgeRealizedFx, impact);
          else bridgeReval = sum(bridgeReval, impact);
          break;
        case "DEPRECIATION_EXP":
          bridgeDepr = sum(bridgeDepr, impact);
          break;
        case "DISPOSAL_PNL":
          bridgeDisposalPnl = sum(bridgeDisposalPnl, impact);
          break;
        case "OPENING_EQUITY":
          bridgeOpeningAdj = sum(bridgeOpeningAdj, impact);
          break;
      }
    }

    const bridge = {
      openingNetWorth: openingSheet.netWorth,
      operatingIncome: bridgeIncome,
      regularExpense: bridgeRegularExpense,
      extraordinaryExpense: bridgeExtraordinaryExpense,
      investmentRevaluation: bridgeReval,
      realizedFx: bridgeRealizedFx,
      depreciation: bridgeDepr,
      disposalPnl: bridgeDisposalPnl,
      openingAdjustments: bridgeOpeningAdj,
      closingNetWorth: closingSheet.netWorth,
    };

    // 2. Monthly series (every calendar month from fromDate..toDate)
    const startMonthNum = monthNumber(from.slice(0, 7));
    const endMonthNum = monthNumber(to.slice(0, 7));
    const monthList: string[] = [];
    for (let m = startMonthNum; m <= endMonthNum; m++) {
      monthList.push(monthText(m));
    }

    type MonthAccum = {
      income: number;
      regularExpense: number;
      extraordinaryExpense: number;
      capex: number;
      depreciation: number;
      netCashflow: number;
      investmentRevaluation: number;
      openingAdjustments: number;
      netWorthDelta: number;
      liquidDelta: number;
      investmentDelta: number;
      hasActivity: boolean;
    };
    const monthMap = new Map<string, MonthAccum>(
      monthList.map((m) => [
        m,
        {
          income: 0,
          regularExpense: 0,
          extraordinaryExpense: 0,
          capex: 0,
          depreciation: 0,
          netCashflow: 0,
          investmentRevaluation: 0,
          openingAdjustments: 0,
          netWorthDelta: 0,
          liquidDelta: 0,
          investmentDelta: 0,
          hasActivity: false,
        },
      ]),
    );

    const monthExpr = sql<string>`substr(${journalEntries.entryDate}, 1, 7)`;
    const monthlyRows = tx
      .select({
        month: monthExpr,
        rootType: accounts.rootType,
        subtype: accounts.subtype,
        includeInLiquid: accounts.includeInLiquid,
        cashflowType: journalEntries.cashflowType,
        excluded: journalEntries.excludeFromBudget,
        amount: sumBase,
      })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(between(journalEntries.entryDate, from, to))
      .groupBy(
        monthExpr,
        accounts.rootType,
        accounts.subtype,
        accounts.includeInLiquid,
        journalEntries.cashflowType,
        journalEntries.excludeFromBudget,
      )
      .all();

    const liquidSubtypes = new Set<Account["subtype"]>(["CASH", "CHECKING", "SAVING", "CREDIT"]);
    for (const row of monthlyRows) {
      const acc = monthMap.get(row.month);
      if (!acc) continue;
      const amt = integer(row.amount);

      if (row.rootType === "ASSET" || row.rootType === "LIABILITY") {
        acc.netWorthDelta = sum(acc.netWorthDelta, amt);
        if (liquidSubtypes.has(row.subtype) && row.includeInLiquid) {
          acc.liquidDelta = sum(acc.liquidDelta, amt);
        }
        if (row.subtype === "INVESTMENT") {
          acc.investmentDelta = sum(acc.investmentDelta, amt);
        }
        if (
          liquidSubtypes.has(row.subtype) &&
          (row.cashflowType === "OPERATING" ||
            row.cashflowType === "CAPEX" ||
            row.cashflowType === "ASSET_DISPOSE_CASH")
        ) {
          acc.netCashflow = sum(acc.netCashflow, amt);
          if (row.cashflowType === "CAPEX") {
            acc.capex = sum(acc.capex, -amt);
          }
        }
      } else {
        switch (row.subtype) {
          case "OPERATING_INCOME":
            acc.income = sum(acc.income, -amt);
            if (amt !== 0) acc.hasActivity = true;
            break;
          case "OPERATING_EXPENSE":
            if (row.excluded) acc.extraordinaryExpense = sum(acc.extraordinaryExpense, amt);
            else acc.regularExpense = sum(acc.regularExpense, amt);
            if (amt !== 0) acc.hasActivity = true;
            break;
          case "DEPRECIATION_EXP":
            acc.depreciation = sum(acc.depreciation, amt);
            break;
          case "UNREALIZED_PNL":
            acc.investmentRevaluation = sum(acc.investmentRevaluation, -amt);
            break;
          case "OPENING_EQUITY":
            acc.openingAdjustments = sum(acc.openingAdjustments, -amt);
            break;
        }
      }
    }

    let runningNetWorth = openingSheet.netWorth;
    let runningLiquid = openingSheet.liquidNetWorth;
    let runningInvestment = openingSheet.investmentNet;
    let activeMonthCount = 0;

    const monthly = monthList.map((m) => {
      const a = monthMap.get(m)!;
      if (a.hasActivity) activeMonthCount += 1;
      runningNetWorth = sum(runningNetWorth, a.netWorthDelta);
      runningLiquid = sum(runningLiquid, a.liquidDelta);
      runningInvestment = sum(runningInvestment, a.investmentDelta);
      return {
        month: m,
        income: a.income,
        regularExpense: a.regularExpense,
        extraordinaryExpense: a.extraordinaryExpense,
        capex: a.capex,
        depreciation: a.depreciation,
        netCashflow: a.netCashflow,
        investmentRevaluation: a.investmentRevaluation,
        openingAdjustments: a.openingAdjustments,
        closingNetWorth: runningNetWorth,
        closingLiquidNetWorth: runningLiquid,
        closingInvestmentNet: runningInvestment,
      };
    });

    // 3. Expense categories (grouped hierarchically by parent -> children)
    const expenseRows = tx
      .select({
        accountId: accounts.id,
        excluded: journalEntries.excludeFromBudget,
        amount: sumBase,
        entryCount: sql<number>`count(distinct ${journalEntries.id})`,
      })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          between(journalEntries.entryDate, from, to),
          eq(accounts.subtype, "OPERATING_EXPENSE"),
        ),
      )
      .groupBy(accounts.id, journalEntries.excludeFromBudget)
      .all();

    const expByAcc = new Map<
      string,
      { regular: number; extraordinary: number; entries: number }
    >();
    for (const row of expenseRows) {
      const prev = expByAcc.get(row.accountId) ?? { regular: 0, extraordinary: 0, entries: 0 };
      const amt = integer(row.amount);
      if (row.excluded) prev.extraordinary = sum(prev.extraordinary, amt);
      else prev.regular = sum(prev.regular, amt);
      prev.entries += integer(row.entryCount);
      expByAcc.set(row.accountId, prev);
    }

    const parentBuckets = new Map<string, PeriodExpenseCategoryNode>();
    const ensureBucket = (acc: Account): PeriodExpenseCategoryNode => {
      let node = parentBuckets.get(acc.id);
      if (!node) {
        node = {
          accountId: acc.id,
          name: acc.name,
          parentId: acc.parentId,
          regularMinor: 0,
          extraordinaryMinor: 0,
          totalMinor: 0,
          entryCount: 0,
          children: [],
        };
        parentBuckets.set(acc.id, node);
      }
      return node;
    };

    for (const [accId, stats] of expByAcc.entries()) {
      const acc = accountById.get(accId);
      if (!acc) continue;
      const totalAmt = sum(stats.regular, stats.extraordinary);
      if (totalAmt === 0) continue;

      const parent = acc.parentId ? accountById.get(acc.parentId) : undefined;
      if (parent && parent.subtype === "OPERATING_EXPENSE") {
        const bucket = ensureBucket(parent);
        bucket.regularMinor = sum(bucket.regularMinor, stats.regular);
        bucket.extraordinaryMinor = sum(bucket.extraordinaryMinor, stats.extraordinary);
        bucket.totalMinor = sum(bucket.totalMinor, totalAmt);
        bucket.entryCount += stats.entries;
        bucket.children.push({
          accountId: acc.id,
          name: acc.name,
          regularMinor: stats.regular,
          extraordinaryMinor: stats.extraordinary,
          totalMinor: totalAmt,
          entryCount: stats.entries,
        });
      } else {
        const bucket = ensureBucket(acc);
        bucket.regularMinor = sum(bucket.regularMinor, stats.regular);
        bucket.extraordinaryMinor = sum(bucket.extraordinaryMinor, stats.extraordinary);
        bucket.totalMinor = sum(bucket.totalMinor, totalAmt);
        bucket.entryCount += stats.entries;
      }
    }

    const expenseCategories = [...parentBuckets.values()]
      .filter((b) => b.totalMinor > 0)
      .map((b) => ({
        ...b,
        children: b.children.sort((a, c) => c.totalMinor - a.totalMinor),
      }))
      .sort((a, b) => b.totalMinor - a.totalMinor);

    // 4. Income categories
    const incomeRows = tx
      .select({
        accountId: accounts.id,
        amount: sumBase,
        entryCount: sql<number>`count(distinct ${journalEntries.id})`,
      })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          between(journalEntries.entryDate, from, to),
          eq(accounts.subtype, "OPERATING_INCOME"),
        ),
      )
      .groupBy(accounts.id)
      .all();

    const incomeCategories = incomeRows
      .map((row) => {
        const acc = accountById.get(row.accountId);
        return {
          accountId: row.accountId,
          name: acc?.name ?? row.accountId,
          parentId: acc?.parentId ?? null,
          amountMinor: -integer(row.amount),
          entryCount: integer(row.entryCount),
        };
      })
      .filter((r) => r.amountMinor > 0)
      .sort((a, b) => b.amountMinor - a.amountMinor);

    // 5. Top single outflows (EXPENSE + ASSET_BUY)
    const topRaw = tx
      .select({
        entryId: journalEntries.id,
        entryDate: journalEntries.entryDate,
        description: journalEntries.description,
        intentType: journalEntries.intentType,
        excludeFromBudget: journalEntries.excludeFromBudget,
        categoryName: accounts.name,
        amountMinor: sumBase,
      })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          between(journalEntries.entryDate, from, to),
          inArray(journalEntries.intentType, ["EXPENSE", "ASSET_BUY"]),
          inArray(accounts.subtype, ["OPERATING_EXPENSE", "FIXED_ORIG"]),
        ),
      )
      .groupBy(journalEntries.id, accounts.id)
      .orderBy(desc(sumBase), desc(journalEntries.entryDate))
      .limit(8)
      .all();

    const topExpenses = topRaw
      .map((r) => ({
        entryId: r.entryId,
        entryDate: r.entryDate,
        description: r.description,
        intentType: r.intentType as "EXPENSE" | "ASSET_BUY",
        excludeFromBudget: Boolean(r.excludeFromBudget),
        categoryName: r.categoryName,
        amountMinor: integer(r.amountMinor),
      }))
      .filter((r) => r.amountMinor > 0);

    // 6. Account-level Balance Sheet comparison (Opening vs Closing)
    const openingAccRows = tx
      .select({ accountId: postings.accountId, amount: sumBase })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          lte(journalEntries.entryDate, openingAsOf),
          inArray(accounts.rootType, ["ASSET", "LIABILITY"]),
        ),
      )
      .groupBy(postings.accountId)
      .all();
    const closingAccRows = tx
      .select({ accountId: postings.accountId, amount: sumBase })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          lte(journalEntries.entryDate, to),
          inArray(accounts.rootType, ["ASSET", "LIABILITY"]),
        ),
      )
      .groupBy(postings.accountId)
      .all();

    const openingByAcc = new Map(openingAccRows.map((r) => [r.accountId, integer(r.amount)]));
    const closingByAcc = new Map(closingAccRows.map((r) => [r.accountId, integer(r.amount)]));

    const groupOrder: BalanceSheetGroupKey[] = [
      "LIQUID_ASSETS",
      "INVESTMENT",
      "RESTRICTED_SAVINGS",
      "RECEIVABLE",
      "FIXED",
      "CREDIT_LIABILITIES",
      "LONG_TERM_LIABILITIES",
    ];
    const groupMap = new Map<
      BalanceSheetGroupKey,
      PeriodReport["balanceSheet"]["groups"][number]
    >(
      groupOrder.map((key) => [
        key,
        { key, openingMinor: 0, closingMinor: 0, changeMinor: 0, accounts: [] },
      ]),
    );

    const allAssetRows = tx.select().from(fixedAssets).all();
    const assetByOrigId = new Map(allAssetRows.map((a) => [a.origAccountId, a]));

    for (const acc of allAccounts) {
      if (acc.rootType !== "ASSET" && acc.rootType !== "LIABILITY") continue;
      if (acc.subtype === "FIXED_ORIG" || acc.subtype === "FIXED_DEPR") continue;
      const gKey = balanceGroupFor(acc);
      if (!gKey) continue;
      const openVal = openingByAcc.get(acc.id) ?? 0;
      const closeVal = closingByAcc.get(acc.id) ?? 0;
      if (openVal === 0 && closeVal === 0) continue;
      const grp = groupMap.get(gKey)!;
      const delta = sum(closeVal, -openVal);
      grp.openingMinor = sum(grp.openingMinor, openVal);
      grp.closingMinor = sum(grp.closingMinor, closeVal);
      grp.changeMinor = sum(grp.changeMinor, delta);
      grp.accounts.push({
        accountId: acc.id,
        name: acc.name,
        subtype: acc.subtype,
        currency: acc.currency,
        walletGroup: acc.walletGroup,
        includeInLiquid: acc.includeInLiquid,
        openingMinor: openVal,
        closingMinor: closeVal,
        changeMinor: delta,
      });
    }

    // Fixed assets: pair FIXED_ORIG + FIXED_DEPR per asset so the sheet shows net book value cleanly.
    const fixedGroup = groupMap.get("FIXED")!;
    const periodDeprRows = tx
      .select({ accountId: postings.accountId, amount: sumBase })
      .from(postings)
      .innerJoin(journalEntries, byEntry)
      .innerJoin(accounts, byAccount)
      .where(
        and(
          between(journalEntries.entryDate, from, to),
          eq(accounts.subtype, "FIXED_DEPR"),
          eq(journalEntries.intentType, "DEPRECIATION"),
        ),
      )
      .groupBy(postings.accountId)
      .all();
    const periodDeprByDeprAcc = new Map(
      periodDeprRows.map((r) => [r.accountId, -integer(r.amount)]),
    );

    let disposalProceedsMinor = 0;
    let disposedCount = 0;
    const fixedItems: PeriodReport["fixedAssets"]["items"] = [];

    for (const asset of allAssetRows) {
      const openNet = sum(
        openingByAcc.get(asset.origAccountId) ?? 0,
        openingByAcc.get(asset.deprAccountId) ?? 0,
      );
      const closeNet = sum(
        closingByAcc.get(asset.origAccountId) ?? 0,
        closingByAcc.get(asset.deprAccountId) ?? 0,
      );
      const periodDepr = periodDeprByDeprAcc.get(asset.deprAccountId) ?? 0;
      const purchasedInPeriod = asset.purchaseDate >= from && asset.purchaseDate <= to;
      const disposedInPeriod =
        asset.disposedDate !== null && asset.disposedDate >= from && asset.disposedDate <= to;

      if (disposedInPeriod) {
        disposedCount += 1;
        if (asset.disposedProceedsMinor !== null) {
          disposalProceedsMinor = sum(disposalProceedsMinor, asset.disposedProceedsMinor);
        }
      }

      if (openNet !== 0 || closeNet !== 0 || periodDepr !== 0 || purchasedInPeriod || disposedInPeriod) {
        const delta = sum(closeNet, -openNet);
        fixedGroup.openingMinor = sum(fixedGroup.openingMinor, openNet);
        fixedGroup.closingMinor = sum(fixedGroup.closingMinor, closeNet);
        fixedGroup.changeMinor = sum(fixedGroup.changeMinor, delta);
        if (openNet !== 0 || closeNet !== 0) {
          fixedGroup.accounts.push({
            accountId: asset.origAccountId,
            name: asset.name,
            subtype: "FIXED_ORIG",
            currency: getBaseCurrency(tx),
            walletGroup: null,
            includeInLiquid: false,
            openingMinor: openNet,
            closingMinor: closeNet,
            changeMinor: delta,
          });
        }
        fixedItems.push({
          id: asset.id,
          name: asset.name,
          status: asset.status,
          purchaseDate: asset.purchaseDate,
          purchasePriceMinor: asset.purchasePriceMinor,
          salvageValueMinor: asset.salvageValueMinor,
          bookValueMinor: closeNet,
          periodDepreciationMinor: periodDepr,
          deprMethod: asset.deprMethod,
          usefulLifeMonths: asset.usefulLifeMonths,
          disposedDate: asset.disposedDate,
          disposedProceedsMinor: asset.disposedProceedsMinor,
        });
      }
    }

    // Handle any orphan FIXED_ORIG/FIXED_DEPR postings not linked to fixedAssets rows (defensive)
    for (const acc of allAccounts) {
      if (acc.subtype !== "FIXED_ORIG") continue;
      if (assetByOrigId.has(acc.id)) continue;
      const openVal = openingByAcc.get(acc.id) ?? 0;
      const closeVal = closingByAcc.get(acc.id) ?? 0;
      if (openVal === 0 && closeVal === 0) continue;
      const delta = sum(closeVal, -openVal);
      fixedGroup.openingMinor = sum(fixedGroup.openingMinor, openVal);
      fixedGroup.closingMinor = sum(fixedGroup.closingMinor, closeVal);
      fixedGroup.changeMinor = sum(fixedGroup.changeMinor, delta);
    }

    const groups = groupOrder
      .map((key) => {
        const g = groupMap.get(key)!;
        g.accounts.sort((a, b) => Math.abs(b.closingMinor) - Math.abs(a.closingMinor));
        return g;
      })
      .filter((g) => g.openingMinor !== 0 || g.closingMinor !== 0 || g.accounts.length > 0);

    // 7. Headline Summary Metrics
    const income = accrual.operatingIncome;
    const regularExpense = accrual.regularExpense;
    const extraordinaryExpense = accrual.extraordinaryExpense;
    const totalExpense = accrual.operatingExpense;
    const capex = -cashflow.capex;
    const assetDisposeCash = cashflow.assetDisposeCash;
    const totalCashOutflow = sum(cashflow.operatingSpend, capex);
    const regularSavings = sum(income, -regularExpense);
    const totalSavings = sum(income, -totalExpense, -capex, assetDisposeCash);
    const regularSavingsRate = income > 0 ? regularSavings / income : null;
    const totalSavingsRate = income > 0 ? totalSavings / income : null;

    const netWorthChange = sum(closingSheet.netWorth, -openingSheet.netWorth);
    const netWorthChangeRate =
      openingSheet.netWorth > 0 ? netWorthChange / openingSheet.netWorth : null;

    const avgDivisor = activeMonthCount > 0 ? activeMonthCount : Math.max(1, monthList.length);
    const avgMonthlyRegularExpense = Math.round(regularExpense / avgDivisor);
    const liquidRunwayMonths =
      avgMonthlyRegularExpense > 0 && closingSheet.liquidNetWorth > 0
        ? closingSheet.liquidNetWorth / avgMonthlyRegularExpense
        : null;
    const investableClosing = sum(closingSheet.liquidNetWorth, closingSheet.investmentNet);
    const investableRunwayMonths =
      avgMonthlyRegularExpense > 0 && investableClosing > 0
        ? investableClosing / avgMonthlyRegularExpense
        : null;

    const additionsMinor = capex;
    const disposalNetBookMinor = disposedCount > 0 ? Math.max(0, sum(disposalProceedsMinor, -accrual.disposalPnl)) : 0;

    return {
      period: {
        fromDate: from,
        toDate: to,
        openingAsOfDate: openingAsOf,
        monthCount: monthList.length,
        activeMonthCount,
        entryCount,
      },
      summary: {
        income,
        regularExpense,
        extraordinaryExpense,
        totalExpense,
        capex,
        assetDisposeCash,
        totalCashOutflow,
        netCashflow: cashflow.netCashflow,
        depreciation: accrual.depreciation,
        disposalPnl: accrual.disposalPnl,
        accrualNetIncome: accrual.netIncome,
        regularSavings,
        regularSavingsRate,
        totalSavings,
        totalSavingsRate,
        openingNetWorth: openingSheet.netWorth,
        closingNetWorth: closingSheet.netWorth,
        netWorthChange,
        netWorthChangeRate,
        avgMonthlyRegularExpense,
        liquidRunwayMonths,
        investableRunwayMonths,
      },
      bridge,
      monthly,
      expenseCategories,
      incomeCategories,
      topExpenses,
      balanceSheet: {
        opening: openingSheet,
        closing: closingSheet,
        groups,
      },
      fixedAssets: {
        openingNetMinor: openingSheet.fixedNet,
        additionsMinor,
        depreciationMinor: accrual.depreciation,
        disposalNetBookMinor,
        disposalProceedsMinor,
        disposalPnlMinor: accrual.disposalPnl,
        closingNetMinor: closingSheet.fixedNet,
        items: fixedItems.sort((a, b) => b.bookValueMinor - a.bookValueMinor),
      },
    };
  });
}
