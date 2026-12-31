import { and, between, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db";
import { accounts, appSettings, journalEntries, postings, type Account } from "../db/schema";
import { exact, integer, monthNumber, monthText, requireThat, validDate } from "./domain";
import { getActiveReservedMinor } from "./goals";
import { getAccrualReport, getBalanceSheet } from "./reports";
import { getSubscriptionSummary } from "./subscriptions";

export const builtInMilestoneKinds = [
  "EMERGENCY_6M",
  "EMERGENCY_12M",
  "COAST_FIRE",
  "LEAN_FIRE",
  "STANDARD_FIRE",
] as const;

export type BuiltInMilestoneKind = (typeof builtInMilestoneKinds)[number];

export const customMilestoneSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(60),
  targetMinor: z.int().positive(),
});

export const firePlanSchema = z
  .strictObject({
    expenseMode: z.enum(["AUTO_ACCRUAL", "MANUAL"]).default("AUTO_ACCRUAL"),
    includeExtraordinaryInAuto: z.boolean().default(false),
    manualAnnualExpenseMinor: z.int().nonnegative().default(12_000_000),
    swrBps: z.int().min(100).max(1500).default(400),
    expectedRealReturnBps: z.int().min(-500).max(1500).default(400),
    savingsMode: z.enum(["AUTO_12M", "MANUAL"]).default("AUTO_12M"),
    manualMonthlySavingsMinor: z.int().min(-100_000_000_000).max(100_000_000_000).default(0),
    excludedAccountIds: z.array(z.string().min(1)).max(200).default([]),
    deductSinkingFunds: z.boolean().default(true),
    currentAge: z.int().min(16).max(90).nullable().default(null),
    coastTargetAge: z.int().min(20).max(100).nullable().default(null),
    leanFactorBps: z.int().min(3000).max(10000).default(7500),
    primaryMilestoneId: z.string().trim().min(1).max(64).nullable().default(null),
    hiddenBuiltInMilestones: z.array(z.enum(builtInMilestoneKinds)).max(5).default([]),
    customMilestones: z.array(customMilestoneSchema).max(12).default([]),
  })
  .refine(
    (v) => v.currentAge === null || v.coastTargetAge === null || v.coastTargetAge > v.currentAge,
    { message: "Target retirement age must be greater than current age", path: ["coastTargetAge"] },
  );

export const firePlanPatchSchema = z.strictObject({
  expenseMode: z.enum(["AUTO_ACCRUAL", "MANUAL"]).optional(),
  includeExtraordinaryInAuto: z.boolean().optional(),
  manualAnnualExpenseMinor: z.int().nonnegative().optional(),
  swrBps: z.int().min(100).max(1500).optional(),
  expectedRealReturnBps: z.int().min(-500).max(1500).optional(),
  savingsMode: z.enum(["AUTO_12M", "MANUAL"]).optional(),
  manualMonthlySavingsMinor: z.int().min(-100_000_000_000).max(100_000_000_000).optional(),
  excludedAccountIds: z.array(z.string().min(1)).max(200).optional(),
  deductSinkingFunds: z.boolean().optional(),
  currentAge: z.int().min(16).max(90).nullable().optional(),
  coastTargetAge: z.int().min(20).max(100).nullable().optional(),
  leanFactorBps: z.int().min(3000).max(10000).optional(),
  primaryMilestoneId: z.string().trim().min(1).max(64).nullable().optional(),
  hiddenBuiltInMilestones: z.array(z.enum(builtInMilestoneKinds)).max(5).optional(),
  customMilestones: z.array(customMilestoneSchema).max(12).optional(),
});

export type FirePlanConfig = z.infer<typeof firePlanSchema>;
export type FirePlanPatch = z.infer<typeof firePlanPatchSchema>;

export const DEFAULT_FIRE_PLAN: FirePlanConfig = firePlanSchema.parse({});

export type FireMilestoneStatus = {
  id: string;
  label: string;
  kind: "EMERGENCY_6M" | "EMERGENCY_12M" | "COAST_FIRE" | "LEAN_FIRE" | "STANDARD_FIRE" | "CUSTOM";
  targetMinor: number;
  currentMinor: number;
  progressRatio: number | null;
  reached: boolean;
  monthsRemaining: number | null;
  projectedDate: string | null;
};

export type FireProjectionPoint = {
  monthOffset: number;
  yearMonth: string;
  projectedCapitalMinor: number;
};

export type FireAccountEntry = {
  accountId: string;
  name: string;
  subtype: Account["subtype"];
  currency: string;
  balanceMinor: number;
  excluded: boolean;
};

export type FireSummary = {
  asOfDate: string;
  plan: FirePlanConfig;
  trailing: {
    fromDate: string;
    toDate: string;
    observedMonths: number;
    incomeMinor: number;
    regularExpenseMinor: number;
    extraordinaryExpenseMinor: number;
    depreciationMinor: number;
    autoAnnualExpenseMinor: number;
    autoMonthlySavingsMinor: number;
    savingsRate: number | null;
  };
  capital: {
    liquidNetWorthMinor: number;
    investmentNetMinor: number;
    fixedNetMinor: number;
    lockedNonLiquidMinor: number;
    excludedAccountsMinor: number;
    excludedLiquidMinor: number;
    excludedInvestmentMinor: number;
    activeSinkingFundsMinor: number;
    deductedSinkingFundsMinor: number;
    freeLiquidMinor: number;
    usableLiquidMinor: number;
    usableInvestmentMinor: number;
    fiCapitalMinor: number;
    eligibleAccounts: FireAccountEntry[];
  };
  metrics: {
    effectiveAnnualExpenseMinor: number;
    effectiveMonthlyExpenseMinor: number;
    effectiveMonthlySavingsMinor: number;
    swrRatio: number;
    realReturnRatio: number;
    fiTargetMinor: number;
    leanTargetMinor: number;
    coastTargetMinor: number | null;
    progressRatio: number | null;
    passiveAnnualIncomeMinor: number;
    passiveMonthlyIncomeMinor: number;
    passiveCoverageRatio: number | null;
    liquidRunwayMonths: number | null;
    fiRunwayYears: number | null;
    monthsToFi: number | null;
    projectedFiMonth: string | null;
  };
  milestones: FireMilestoneStatus[];
  projection: FireProjectionPoint[];
  subscriptions: {
    activeCount: number;
    totalMonthlyEquivalentMinor: number;
    essentialMonthlyMinor: number;
    discretionaryMonthlyMinor: number;
    amortizedMonthlyBudgetMinor: number;
  };
};

const FIRE_PLAN_KEY = "fire_plan";
const MAX_PROJECTION_MONTHS = 600; // 50 years

function sum(...values: number[]): number {
  return exact(values.reduce((acc, n) => acc + BigInt(integer(n)), 0n));
}

export function getFirePlan(db: DB): FirePlanConfig {
  const row = db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, FIRE_PLAN_KEY))
    .get();
  if (!row) return { ...DEFAULT_FIRE_PLAN, excludedAccountIds: [], customMilestones: [] };
  try {
    const parsed = firePlanSchema.safeParse(JSON.parse(row.value));
    if (parsed.success) return parsed.data;
  } catch {
    // Fall back to defaults if corrupted.
  }
  return { ...DEFAULT_FIRE_PLAN, excludedAccountIds: [], customMilestones: [] };
}

export function updateFirePlan(db: DB, patch: FirePlanPatch): FirePlanConfig {
  return db.transaction(
    (tx) => {
      const current = getFirePlan(tx);
      const merged = firePlanSchema.parse({
        ...current,
        ...patch,
        excludedAccountIds:
          patch.excludedAccountIds !== undefined
            ? [...new Set(patch.excludedAccountIds)]
            : current.excludedAccountIds,
        hiddenBuiltInMilestones:
          patch.hiddenBuiltInMilestones !== undefined
            ? [...new Set(patch.hiddenBuiltInMilestones)]
            : current.hiddenBuiltInMilestones,
      });
      tx.insert(appSettings)
        .values({ key: FIRE_PLAN_KEY, value: JSON.stringify(merged) })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: JSON.stringify(merged) },
        })
        .run();
      return merged;
    },
    { behavior: "immediate" },
  );
}

export function writeFirePlanRaw(tx: DB, plan: FirePlanConfig): void {
  const validated = firePlanSchema.parse(plan);
  tx.insert(appSettings)
    .values({ key: FIRE_PLAN_KEY, value: JSON.stringify(validated) })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value: JSON.stringify(validated) },
    })
    .run();
}

function addMonthsToYm(ym: string, offset: number): string {
  return monthText(monthNumber(ym) + offset);
}

function simulateMonthsToTarget(
  initialMinor: number,
  monthlySavingsMinor: number,
  realAnnualReturn: number,
  targets: Map<string, number>,
): {
  monthsByKey: Map<string, number | null>;
  balances: number[];
} {
  const monthsByKey = new Map<string, number | null>();
  for (const [key, target] of targets.entries()) {
    if (target <= 0) {
      monthsByKey.set(key, null);
    } else if (initialMinor >= target) {
      monthsByKey.set(key, 0);
    } else {
      monthsByKey.set(key, null);
    }
  }

  const rMonthly = Math.pow(1 + realAnnualReturn, 1 / 12) - 1;
  const balances: number[] = [Math.round(initialMinor)];
  let bal = initialMinor;

  const remainingKeys = new Set<string>(
    [...monthsByKey.entries()].filter(([, m]) => m === null).map(([k]) => k),
  );

  for (let m = 1; m <= MAX_PROJECTION_MONTHS; m++) {
    bal = bal * (1 + rMonthly) + monthlySavingsMinor;
    if (!Number.isFinite(bal) || bal > Number.MAX_SAFE_INTEGER / 2) {
      bal = Number.MAX_SAFE_INTEGER / 2;
    }
    const rounded = Math.round(bal);
    balances.push(rounded);

    for (const key of remainingKeys) {
      const target = targets.get(key)!;
      if (target > 0 && bal >= target) {
        monthsByKey.set(key, m);
        remainingKeys.delete(key);
      }
    }
  }

  return { monthsByKey, balances };
}

export function getFireSummary(db: DB, asOfDate: string): FireSummary {
  const asOf = validDate(asOfDate);
  const asOfYm = asOf.slice(0, 7);
  const windowStartYm = monthText(monthNumber(asOfYm) - 11);
  const windowFrom = `${windowStartYm}-01`;

  return db.transaction((tx) => {
    const plan = getFirePlan(tx);
    const sheet = getBalanceSheet(tx, asOf);
    const accrual = getAccrualReport(tx, windowFrom, asOf);

    // Determine observed active span in trailing 12m window so partial-year ledgers annualize cleanly.
    const earliestRow = tx
      .select({
        minDate: sql<string | null>`min(${journalEntries.entryDate})`,
      })
      .from(journalEntries)
      .where(
        and(
          between(journalEntries.entryDate, windowFrom, asOf),
          inArray(journalEntries.intentType, ["EXPENSE", "EXPENSE_REFUND", "INCOME", "DEPRECIATION"]),
        ),
      )
      .get();

    let observedMonths = 0;
    if (earliestRow?.minDate) {
      const earliestYm = earliestRow.minDate.slice(0, 7);
      observedMonths = Math.max(1, Math.min(12, monthNumber(asOfYm) - monthNumber(earliestYm) + 1));
    }

    const trailingBurnRaw = sum(
      accrual.regularExpense,
      accrual.depreciation,
      plan.includeExtraordinaryInAuto ? accrual.extraordinaryExpense : 0,
    );
    const autoAnnualExpenseMinor =
      observedMonths > 0 ? Math.max(0, Math.round((trailingBurnRaw * 12) / observedMonths)) : 0;

    // Accrual-smoothed net savings = operating income - (regular + extraordinary + depreciation)
    const trailingNetSavingsRaw = sum(
      accrual.operatingIncome,
      -accrual.regularExpense,
      -accrual.extraordinaryExpense,
      -accrual.depreciation,
    );
    const autoMonthlySavingsMinor =
      observedMonths > 0 ? Math.round(trailingNetSavingsRaw / observedMonths) : 0;
    const savingsRate =
      accrual.operatingIncome > 0 ? trailingNetSavingsRaw / accrual.operatingIncome : null;

    // Per-account balances as of asOfDate for FI capital decomposition.
    const accRows = tx
      .select({
        accountId: accounts.id,
        name: accounts.name,
        subtype: accounts.subtype,
        currency: accounts.currency,
        includeInLiquid: accounts.includeInLiquid,
        balance: sql<number>`coalesce(sum(${postings.baseAmount}), 0)`,
      })
      .from(accounts)
      .leftJoin(
        postings,
        and(
          eq(postings.accountId, accounts.id),
          sql`${postings.entryId} in (select id from journal_entries where entry_date <= ${asOf})`,
        ),
      )
      .where(inArray(accounts.subtype, ["CASH", "CHECKING", "SAVING", "CREDIT", "RECEIVABLE", "INVESTMENT"]))
      .groupBy(accounts.id)
      .orderBy(accounts.name, accounts.id)
      .all();

    const excludedSet = new Set(plan.excludedAccountIds);
    const eligibleAccounts: FireAccountEntry[] = [];
    let excludedLiquidMinor = 0;
    let excludedInvestmentMinor = 0;
    let lockedNonLiquidMinor = 0;

    for (const row of accRows) {
      const balanceMinor = integer(row.balance);
      const isInvestment = row.subtype === "INVESTMENT";
      const isLiquid =
        ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(row.subtype) && row.includeInLiquid;
      if (!isInvestment && !isLiquid) {
        lockedNonLiquidMinor = sum(lockedNonLiquidMinor, balanceMinor);
        continue;
      }
      const excluded = excludedSet.has(row.accountId);
      if (balanceMinor === 0 && !excluded) continue;
      if (excluded) {
        if (isInvestment) {
          excludedInvestmentMinor = sum(excludedInvestmentMinor, balanceMinor);
        } else {
          excludedLiquidMinor = sum(excludedLiquidMinor, balanceMinor);
        }
      }
      eligibleAccounts.push({
        accountId: row.accountId,
        name: row.name,
        subtype: row.subtype,
        currency: row.currency,
        balanceMinor,
        excluded,
      });
    }
    eligibleAccounts.sort((a, b) => Math.abs(b.balanceMinor) - Math.abs(a.balanceMinor));

    const excludedAccountsMinor = sum(excludedLiquidMinor, excludedInvestmentMinor);
    const activeSinkingFundsMinor = getActiveReservedMinor(tx);
    const deductedSinkingFundsMinor = plan.deductSinkingFunds ? activeSinkingFundsMinor : 0;
    const freeLiquidMinor = sum(sheet.liquidNetWorth, -activeSinkingFundsMinor);
    const usableLiquidMinor = sum(
      sheet.liquidNetWorth,
      -excludedLiquidMinor,
      -deductedSinkingFundsMinor,
    );
    const usableInvestmentMinor = sum(sheet.investmentNet, -excludedInvestmentMinor);
    const fiCapitalMinor = sum(usableLiquidMinor, usableInvestmentMinor);

    const effectiveAnnualExpenseMinor =
      plan.expenseMode === "MANUAL" ? plan.manualAnnualExpenseMinor : autoAnnualExpenseMinor;
    const effectiveMonthlyExpenseMinor = Math.round(effectiveAnnualExpenseMinor / 12);
    const effectiveMonthlySavingsMinor =
      plan.savingsMode === "MANUAL" ? plan.manualMonthlySavingsMinor : autoMonthlySavingsMinor;

    const swrRatio = plan.swrBps / 10_000;
    const realReturnRatio = plan.expectedRealReturnBps / 10_000;
    requireThat(swrRatio > 0, "Safe withdrawal rate must be positive");

    const fiTargetMinor =
      effectiveAnnualExpenseMinor > 0 ? Math.round(effectiveAnnualExpenseMinor / swrRatio) : 0;
    const leanTargetMinor = Math.round(fiTargetMinor * (plan.leanFactorBps / 10_000));
    const emergency6mMinor = Math.round(effectiveAnnualExpenseMinor / 2);
    const emergency12mMinor = effectiveAnnualExpenseMinor;

    let coastTargetMinor: number | null = null;
    if (
      plan.currentAge !== null &&
      plan.coastTargetAge !== null &&
      plan.coastTargetAge > plan.currentAge &&
      fiTargetMinor > 0
    ) {
      const years = plan.coastTargetAge - plan.currentAge;
      const factor = Math.pow(1 + realReturnRatio, years);
      if (Number.isFinite(factor) && factor > 0) {
        coastTargetMinor = Math.round(fiTargetMinor / factor);
      }
    }

    const passiveAnnualIncomeMinor = Math.round(Math.max(0, fiCapitalMinor) * swrRatio);
    const passiveMonthlyIncomeMinor = Math.round(passiveAnnualIncomeMinor / 12);
    const progressRatio = fiTargetMinor > 0 ? fiCapitalMinor / fiTargetMinor : null;
    const passiveCoverageRatio =
      effectiveAnnualExpenseMinor > 0 ? passiveAnnualIncomeMinor / effectiveAnnualExpenseMinor : null;
    const liquidRunwayMonths =
      effectiveMonthlyExpenseMinor > 0
        ? Math.max(0, usableLiquidMinor) / effectiveMonthlyExpenseMinor
        : null;
    const fiRunwayYears =
      effectiveAnnualExpenseMinor > 0
        ? Math.max(0, fiCapitalMinor) / effectiveAnnualExpenseMinor
        : null;

    // Build target map for deterministic simulation
    const simTargets = new Map<string, number>();
    if (emergency6mMinor > 0) simTargets.set("emergency_6m", emergency6mMinor);
    if (emergency12mMinor > 0) simTargets.set("emergency_12m", emergency12mMinor);
    if (coastTargetMinor !== null && coastTargetMinor > 0) simTargets.set("coast_fire", coastTargetMinor);
    if (leanTargetMinor > 0) simTargets.set("lean_fire", leanTargetMinor);
    if (fiTargetMinor > 0) simTargets.set("standard_fire", fiTargetMinor);
    for (const cm of plan.customMilestones) {
      simTargets.set(`custom:${cm.id}`, cm.targetMinor);
    }

    const { monthsByKey, balances } = simulateMonthsToTarget(
      fiCapitalMinor,
      effectiveMonthlySavingsMinor,
      realReturnRatio,
      simTargets,
    );

    const makeMilestone = (
      id: string,
      label: string,
      kind: FireMilestoneStatus["kind"],
      targetMinor: number,
      currentMinor = fiCapitalMinor,
    ): FireMilestoneStatus => {
      const months = monthsByKey.get(id) ?? null;
      const reached = targetMinor > 0 && currentMinor >= targetMinor;
      return {
        id,
        label,
        kind,
        targetMinor,
        currentMinor,
        progressRatio: targetMinor > 0 ? currentMinor / targetMinor : null,
        reached,
        monthsRemaining: reached ? 0 : months,
        projectedDate:
          reached ? asOfYm : months !== null ? addMonthsToYm(asOfYm, months) : null,
      };
    };

    const hiddenSet = new Set(plan.hiddenBuiltInMilestones);
    const milestones: FireMilestoneStatus[] = [];
    if (emergency6mMinor > 0 && !hiddenSet.has("EMERGENCY_6M")) {
      milestones.push(makeMilestone("emergency_6m", "Emergency buffer (6m)", "EMERGENCY_6M", emergency6mMinor));
    }
    if (emergency12mMinor > 0 && !hiddenSet.has("EMERGENCY_12M")) {
      milestones.push(makeMilestone("emergency_12m", "Safety runway (12m)", "EMERGENCY_12M", emergency12mMinor));
    }
    if (coastTargetMinor !== null && coastTargetMinor > 0 && !hiddenSet.has("COAST_FIRE")) {
      milestones.push(makeMilestone("coast_fire", "Coast FIRE", "COAST_FIRE", coastTargetMinor));
    }
    if (leanTargetMinor > 0 && leanTargetMinor !== fiTargetMinor && !hiddenSet.has("LEAN_FIRE")) {
      milestones.push(makeMilestone("lean_fire", "Lean FIRE", "LEAN_FIRE", leanTargetMinor));
    }
    if (fiTargetMinor > 0 && !hiddenSet.has("STANDARD_FIRE")) {
      milestones.push(makeMilestone("standard_fire", "Standard FIRE", "STANDARD_FIRE", fiTargetMinor));
    }
    for (const cm of plan.customMilestones) {
      milestones.push(makeMilestone(`custom:${cm.id}`, cm.label, "CUSTOM", cm.targetMinor));
    }
    milestones.sort((a, b) => a.targetMinor - b.targetMinor);

    const monthsToFi = fiTargetMinor > 0 ? (monthsByKey.get("standard_fire") ?? null) : null;
    const projectedFiMonth =
      monthsToFi !== null ? addMonthsToYm(asOfYm, monthsToFi) : null;

    // Sample compact chart projection points
    const horizonMonths =
      monthsToFi !== null
        ? Math.min(MAX_PROJECTION_MONTHS, Math.max(60, Math.ceil(monthsToFi * 1.15)))
        : 180;
    const step = horizonMonths <= 36 ? 3 : horizonMonths <= 120 ? 6 : 12;
    const projection: FireProjectionPoint[] = [];
    for (let m = 0; m <= horizonMonths; m += step) {
      projection.push({
        monthOffset: m,
        yearMonth: addMonthsToYm(asOfYm, m),
        projectedCapitalMinor: balances[m] ?? balances[balances.length - 1]!,
      });
    }
    if (projection[projection.length - 1]?.monthOffset !== horizonMonths) {
      projection.push({
        monthOffset: horizonMonths,
        yearMonth: addMonthsToYm(asOfYm, horizonMonths),
        projectedCapitalMinor: balances[horizonMonths] ?? balances[balances.length - 1]!,
      });
    }

    return {
      asOfDate: asOf,
      plan,
      trailing: {
        fromDate: windowFrom,
        toDate: asOf,
        observedMonths,
        incomeMinor: accrual.operatingIncome,
        regularExpenseMinor: accrual.regularExpense,
        extraordinaryExpenseMinor: accrual.extraordinaryExpense,
        depreciationMinor: accrual.depreciation,
        autoAnnualExpenseMinor,
        autoMonthlySavingsMinor,
        savingsRate,
      },
      capital: {
        liquidNetWorthMinor: sheet.liquidNetWorth,
        investmentNetMinor: sheet.investmentNet,
        fixedNetMinor: sheet.fixedNet,
        lockedNonLiquidMinor,
        excludedAccountsMinor,
        excludedLiquidMinor,
        excludedInvestmentMinor,
        activeSinkingFundsMinor,
        deductedSinkingFundsMinor,
        freeLiquidMinor,
        usableLiquidMinor,
        usableInvestmentMinor,
        fiCapitalMinor,
        eligibleAccounts,
      },
      metrics: {
        effectiveAnnualExpenseMinor,
        effectiveMonthlyExpenseMinor,
        effectiveMonthlySavingsMinor,
        swrRatio,
        realReturnRatio,
        fiTargetMinor,
        leanTargetMinor,
        coastTargetMinor,
        progressRatio,
        passiveAnnualIncomeMinor,
        passiveMonthlyIncomeMinor,
        passiveCoverageRatio,
        liquidRunwayMonths,
        fiRunwayYears,
        monthsToFi,
        projectedFiMonth,
      },
      milestones,
      projection,
      subscriptions: (() => {
        const sub = getSubscriptionSummary(tx, asOf);
        return {
          activeCount: sub.activeCount,
          totalMonthlyEquivalentMinor: sub.totalMonthlyEquivalentMinor,
          essentialMonthlyMinor: sub.essentialMonthlyMinor,
          discretionaryMonthlyMinor: sub.discretionaryMonthlyMinor,
          amortizedMonthlyBudgetMinor: sub.amortizedMonthlyBudgetMinor,
        };
      })(),
    };
  });
}
