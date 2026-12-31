import { and, asc, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db/types";
import {
  accounts,
  exchangeRates,
  fixedAssets,
  subscriptionCycles,
  subscriptionStatuses,
  subscriptions,
  type Subscription,
} from "../db/schema";
import { convert, isValidCurrency } from "../shared/money";
import { monthlyCharge } from "./depreciation";
import {
  getAccount,
  getBaseCurrency,
  integer,
  ledgerDate,
  monthNumber,
  NotFound,
  requireThat,
  validDate,
} from "./domain";
import { prepareIntent } from "./fx";
import { postIntent, type Intent } from "./intents";

export type SubscriptionCycle = (typeof subscriptionCycles)[number];
export type SubscriptionStatus = (typeof subscriptionStatuses)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const isoCurrency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/)
  .refine(isValidCurrency, "Unsupported currency code");

export const createSubscriptionSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  amountMinor: z.int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: isoCurrency.optional(),
  billingCycle: z.enum(subscriptionCycles).default("MONTHLY"),
  cycleMonths: z.int().min(1).max(120).optional(),
  nextBillingDate: isoDate,
  paymentAccountId: z.string().trim().min(1),
  expenseAccountId: z.string().trim().min(1),
  autoPost: z.boolean().default(false),
  isEssential: z.boolean().default(false),
  status: z.enum(subscriptionStatuses).default("ACTIVE"),
  trialEndDate: isoDate.nullable().optional(),
  notes: z.string().trim().max(500).default(""),
});

export const updateSubscriptionSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  amountMinor: z.int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  currency: isoCurrency.optional(),
  billingCycle: z.enum(subscriptionCycles).optional(),
  cycleMonths: z.int().min(1).max(120).optional(),
  nextBillingDate: isoDate.optional(),
  paymentAccountId: z.string().trim().min(1).optional(),
  expenseAccountId: z.string().trim().min(1).optional(),
  autoPost: z.boolean().optional(),
  isEssential: z.boolean().optional(),
  status: z.enum(subscriptionStatuses).optional(),
  trialEndDate: isoDate.nullable().optional(),
  notes: z.string().trim().max(500).optional(),
});

export const chargeSubscriptionSchema = z.strictObject({
  entryDate: isoDate.optional(),
  amountMinor: z.int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  fxRate: z.number().positive().finite().optional(),
  actualBaseAmountMinor: z.int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  description: z.string().trim().min(1).max(160).optional(),
  excludeFromBudget: z.boolean().optional(),
});

export type CreateSubscriptionInput = z.infer<typeof createSubscriptionSchema>;
export type UpdateSubscriptionInput = z.infer<typeof updateSubscriptionSchema>;
export type ChargeSubscriptionInput = z.infer<typeof chargeSubscriptionSchema>;

export function resolveCycleMonths(cycle: SubscriptionCycle, customMonths?: number): number {
  switch (cycle) {
    case "WEEKLY":
      return 1;
    case "MONTHLY":
      return 1;
    case "QUARTERLY":
      return 3;
    case "SEMIANNUAL":
      return 6;
    case "YEARLY":
      return 12;
    case "CUSTOM_MONTHS":
      return Math.max(1, Math.min(120, Math.trunc(customMonths ?? 1)));
  }
}

/**
 * Multi-month subscriptions (Quarterly / Semiannual / Yearly / Custom > 1m) post full cashflow
 * on charge date with excludeFromBudget=true, and contribute their monthly amortized equivalent
 * to the monthly daily budget progress bar without double-counting in ledger reports.
 */
export function isAmortizedCycle(cycle: SubscriptionCycle, cycleMonths: number): boolean {
  if (cycle === "QUARTERLY" || cycle === "SEMIANNUAL" || cycle === "YEARLY") return true;
  if (cycle === "CUSTOM_MONTHS" && cycleMonths > 1) return true;
  return false;
}

export function advanceBillingDate(iso: string, cycle: SubscriptionCycle, cycleMonths: number): string {
  validDate(iso);
  if (cycle === "WEEKLY") {
    const dt = new Date(`${iso}T12:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + 7);
    return dt.toISOString().slice(0, 10);
  }
  const monthsToAdd = resolveCycleMonths(cycle, cycleMonths);
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const totalMonths = y * 12 + (m - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

export function monthlyEquivalentMinor(baseMinor: number, cycle: SubscriptionCycle, cycleMonths: number): number {
  if (cycle === "WEEKLY") return Math.round((baseMinor * 52) / 12);
  return Math.round(baseMinor / resolveCycleMonths(cycle, cycleMonths));
}

export function annualizedMinor(baseMinor: number, cycle: SubscriptionCycle, cycleMonths: number): number {
  if (cycle === "WEEKLY") return baseMinor * 52;
  return Math.round((baseMinor * 12) / resolveCycleMonths(cycle, cycleMonths));
}

function diffDays(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function latestRateToBase(db: DB, currency: string, baseCurrency: string, asOfDate: string): number | null {
  if (currency === baseCurrency) return 1;
  const dated = db
    .select({ rate: exchangeRates.rate })
    .from(exchangeRates)
    .where(
      and(
        eq(exchangeRates.fromCurrency, currency),
        eq(exchangeRates.toCurrency, baseCurrency),
        lte(exchangeRates.date, asOfDate),
      ),
    )
    .orderBy(desc(exchangeRates.date))
    .limit(1)
    .get();
  if (dated) return dated.rate;
  const latest = db
    .select({ rate: exchangeRates.rate })
    .from(exchangeRates)
    .where(and(eq(exchangeRates.fromCurrency, currency), eq(exchangeRates.toCurrency, baseCurrency)))
    .orderBy(desc(exchangeRates.date))
    .limit(1)
    .get();
  return latest?.rate ?? null;
}

function validateAccountsForSub(
  db: DB,
  paymentAccountId: string,
  expenseAccountId: string,
  currency: string,
  baseCurrency: string,
) {
  const pay = getAccount(db, paymentAccountId);
  requireThat(
    !pay.isArchived && ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(pay.subtype),
    "Choose an active payment account for the subscription",
  );
  const exp = getAccount(db, expenseAccountId);
  requireThat(
    !exp.isArchived && exp.subtype === "OPERATING_EXPENSE",
    "Choose an active expense category for the subscription",
  );
  if (currency !== pay.currency) {
    requireThat(
      pay.currency === baseCurrency && exp.currency === baseCurrency,
      `Foreign-currency subscription requires either a ${currency} payment account or a ${baseCurrency} payment card`,
    );
  }
  return { pay, exp };
}

export type SubscriptionView = Subscription & {
  paymentAccountName: string;
  expenseAccountName: string;
  baseAmountMinor: number | null;
  fxRate: number | null;
  monthlyEquivalentMinor: number | null;
  annualizedMinor: number | null;
  isAmortized: boolean;
  daysUntilBilling: number;
  isDue: boolean;
  isUpcoming14d: boolean;
};

export type SubscriptionSummary = {
  asOfDate: string;
  baseCurrency: string;
  activeCount: number;
  trialCount: number;
  pausedCount: number;
  dueCount: number;
  upcoming14dCount: number;
  totalMonthlyEquivalentMinor: number;
  annualizedMinor: number;
  essentialMonthlyMinor: number;
  discretionaryMonthlyMinor: number;
  amortizedMonthlyBudgetMinor: number;
  monthlyDepreciationMinor: number;
  fixedMonthlyBurnMinor: number;
  missingFxCurrencies: string[];
};

function enrichSubscription(
  db: DB,
  sub: Subscription,
  accountNames: Map<string, string>,
  baseCurrency: string,
  asOfDate: string,
): SubscriptionView {
  const fxRate = latestRateToBase(db, sub.currency, baseCurrency, asOfDate);
  const baseAmountMinor =
    sub.currency === baseCurrency
      ? sub.amountMinor
      : fxRate !== null
        ? convert(sub.amountMinor, sub.currency, fxRate, true, 0, baseCurrency)
        : null;
  const amortized = isAmortizedCycle(sub.billingCycle, sub.cycleMonths);
  const monthly =
    baseAmountMinor !== null ? monthlyEquivalentMinor(baseAmountMinor, sub.billingCycle, sub.cycleMonths) : null;
  const annual =
    baseAmountMinor !== null ? annualizedMinor(baseAmountMinor, sub.billingCycle, sub.cycleMonths) : null;
  const days = diffDays(asOfDate, sub.nextBillingDate);
  const billable = sub.status === "ACTIVE" || sub.status === "TRIAL";
  return {
    ...sub,
    paymentAccountName: accountNames.get(sub.paymentAccountId) ?? sub.paymentAccountId,
    expenseAccountName: accountNames.get(sub.expenseAccountId) ?? sub.expenseAccountId,
    baseAmountMinor,
    fxRate,
    monthlyEquivalentMinor: monthly,
    annualizedMinor: annual,
    isAmortized: amortized,
    daysUntilBilling: days,
    isDue: billable && days <= 0,
    isUpcoming14d: billable && days > 0 && days <= 14,
  };
}

export function listSubscriptions(db: DB, asOfDate: string = ledgerDate()): SubscriptionView[] {
  validDate(asOfDate);
  const baseCurrency = getBaseCurrency(db);
  const rows = db
    .select()
    .from(subscriptions)
    .orderBy(asc(subscriptions.nextBillingDate), asc(subscriptions.name))
    .all();
  const acctRows = db.select({ id: accounts.id, name: accounts.name }).from(accounts).all();
  const names = new Map(acctRows.map((a) => [a.id, a.name]));
  return rows.map((sub) => enrichSubscription(db, sub, names, baseCurrency, asOfDate));
}

export function getSubscriptionSummary(db: DB, asOfDate: string = ledgerDate()): SubscriptionSummary {
  validDate(asOfDate);
  const baseCurrency = getBaseCurrency(db);
  const items = listSubscriptions(db, asOfDate);

  let activeCount = 0;
  let trialCount = 0;
  let pausedCount = 0;
  let dueCount = 0;
  let upcoming14dCount = 0;
  let totalMonthly = 0;
  let totalAnnual = 0;
  let essentialMonthly = 0;
  let discretionaryMonthly = 0;
  let amortizedMonthlyBudget = 0;
  const missingFx = new Set<string>();

  for (const sub of items) {
    if (sub.status === "ACTIVE") activeCount++;
    else if (sub.status === "TRIAL") trialCount++;
    else if (sub.status === "PAUSED") pausedCount++;

    if (sub.isDue) dueCount++;
    else if (sub.isUpcoming14d) upcoming14dCount++;

    if (sub.status === "ACTIVE") {
      if (sub.monthlyEquivalentMinor === null || sub.annualizedMinor === null) {
        missingFx.add(sub.currency);
      } else {
        totalMonthly += sub.monthlyEquivalentMinor;
        totalAnnual += sub.annualizedMinor;
        if (sub.isEssential) essentialMonthly += sub.monthlyEquivalentMinor;
        else discretionaryMonthly += sub.monthlyEquivalentMinor;
        if (sub.isAmortized) amortizedMonthlyBudget += sub.monthlyEquivalentMinor;
      }
    }
  }

  // Monthly fixed-asset depreciation run-rate for "Fixed monthly burn"
  const activeAssets = db
    .select()
    .from(fixedAssets)
    .where(eq(fixedAssets.status, "ACTIVE"))
    .all();
  const asOfMonthNum = monthNumber(asOfDate.slice(0, 7));
  let monthlyDepreciationMinor = 0;
  for (const asset of activeAssets) {
    if (asset.deprMethod === "MARKET_VALUED") continue;
    if (asset.purchaseDate <= asOfDate) {
      const k = asOfMonthNum - monthNumber(asset.purchaseDate.slice(0, 7)) + 1;
      if (k >= 1 && k <= asset.usefulLifeMonths) {
        monthlyDepreciationMinor += monthlyCharge(asset, k);
      }
    }
  }

  return {
    asOfDate,
    baseCurrency,
    activeCount,
    trialCount,
    pausedCount,
    dueCount,
    upcoming14dCount,
    totalMonthlyEquivalentMinor: totalMonthly,
    annualizedMinor: totalAnnual,
    essentialMonthlyMinor: essentialMonthly,
    discretionaryMonthlyMinor: discretionaryMonthly,
    amortizedMonthlyBudgetMinor: amortizedMonthlyBudget,
    monthlyDepreciationMinor,
    fixedMonthlyBurnMinor: monthlyDepreciationMinor + totalMonthly,
    missingFxCurrencies: [...missingFx].sort(),
  };
}

export function createSubscription(db: DB, raw: CreateSubscriptionInput, asOfDate: string = ledgerDate()): SubscriptionView {
  const input = createSubscriptionSchema.parse(raw);
  validDate(input.nextBillingDate);
  if (input.trialEndDate) validDate(input.trialEndDate);
  const baseCurrency = getBaseCurrency(db);
  const currency = input.currency ?? baseCurrency;
  const cycleMonths = resolveCycleMonths(input.billingCycle, input.cycleMonths);
  validateAccountsForSub(db, input.paymentAccountId, input.expenseAccountId, currency, baseCurrency);

  const row = db
    .insert(subscriptions)
    .values({
      name: input.name,
      amountMinor: integer(input.amountMinor),
      currency,
      billingCycle: input.billingCycle,
      cycleMonths,
      nextBillingDate: input.nextBillingDate,
      paymentAccountId: input.paymentAccountId,
      expenseAccountId: input.expenseAccountId,
      autoPost: input.autoPost,
      isEssential: input.isEssential,
      status: input.status,
      trialEndDate: input.trialEndDate ?? null,
      notes: input.notes,
    })
    .returning()
    .get();

  const acctRows = db.select({ id: accounts.id, name: accounts.name }).from(accounts).all();
  const names = new Map(acctRows.map((a) => [a.id, a.name]));
  return enrichSubscription(db, row, names, baseCurrency, asOfDate);
}

export function updateSubscription(
  db: DB,
  id: string,
  raw: UpdateSubscriptionInput,
  asOfDate: string = ledgerDate(),
): SubscriptionView {
  const input = updateSubscriptionSchema.parse(raw);
  requireThat(Object.keys(input).length > 0, "Provide at least one subscription field");
  const existing = db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
  if (!existing) throw new NotFound("Subscription does not exist");

  const baseCurrency = getBaseCurrency(db);
  const nextCurrency = input.currency ?? existing.currency;
  const nextPaymentId = input.paymentAccountId ?? existing.paymentAccountId;
  const nextExpenseId = input.expenseAccountId ?? existing.expenseAccountId;
  const nextCycle = input.billingCycle ?? existing.billingCycle;
  const nextCycleMonths =
    input.billingCycle !== undefined || input.cycleMonths !== undefined
      ? resolveCycleMonths(nextCycle, input.cycleMonths ?? existing.cycleMonths)
      : existing.cycleMonths;
  if (input.nextBillingDate) validDate(input.nextBillingDate);
  if (input.trialEndDate) validDate(input.trialEndDate);
  validateAccountsForSub(db, nextPaymentId, nextExpenseId, nextCurrency, baseCurrency);

  const row = db
    .update(subscriptions)
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.amountMinor !== undefined && { amountMinor: integer(input.amountMinor) }),
      currency: nextCurrency,
      billingCycle: nextCycle,
      cycleMonths: nextCycleMonths,
      ...(input.nextBillingDate !== undefined && { nextBillingDate: input.nextBillingDate }),
      paymentAccountId: nextPaymentId,
      expenseAccountId: nextExpenseId,
      ...(input.autoPost !== undefined && { autoPost: input.autoPost }),
      ...(input.isEssential !== undefined && { isEssential: input.isEssential }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.trialEndDate !== undefined && { trialEndDate: input.trialEndDate }),
      ...(input.notes !== undefined && { notes: input.notes }),
    })
    .where(eq(subscriptions.id, id))
    .returning()
    .get()!;

  const acctRows = db.select({ id: accounts.id, name: accounts.name }).from(accounts).all();
  const names = new Map(acctRows.map((a) => [a.id, a.name]));
  return enrichSubscription(db, row, names, baseCurrency, asOfDate);
}

export function deleteSubscription(db: DB, id: string) {
  const existing = db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
  if (!existing) throw new NotFound("Subscription does not exist");
  db.delete(subscriptions).where(eq(subscriptions.id, id)).run();
  return { deleted: true, id };
}

export async function recordSubscriptionCharge(
  db: DB,
  id: string,
  rawOpts: ChargeSubscriptionInput = {},
  asOfDate: string = ledgerDate(),
): Promise<{ entryId: string; subscription: SubscriptionView }> {
  const opts = chargeSubscriptionSchema.parse(rawOpts);
  const existing = db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
  if (!existing) throw new NotFound("Subscription does not exist");
  requireThat(existing.status !== "CANCELLED", "Cannot charge a cancelled subscription");

  const baseCurrency = getBaseCurrency(db);
  const { pay } = validateAccountsForSub(
    db,
    existing.paymentAccountId,
    existing.expenseAccountId,
    existing.currency,
    baseCurrency,
  );

  const entryDate = opts.entryDate ?? existing.nextBillingDate;
  validDate(entryDate);
  const chargeAmount = integer(opts.amountMinor ?? existing.amountMinor);
  const excludeFromBudget =
    opts.excludeFromBudget ?? isAmortizedCycle(existing.billingCycle, existing.cycleMonths);
  const description = opts.description ?? existing.name;

  const isForeignCardSpend = existing.currency !== pay.currency;
  const intent: Intent = isForeignCardSpend
    ? {
        type: "EXPENSE",
        entryDate,
        description,
        paymentAccountId: existing.paymentAccountId,
        expenseAccountId: existing.expenseAccountId,
        spentCurrency: existing.currency,
        spentAmountMinor: chargeAmount,
        ...(opts.actualBaseAmountMinor !== undefined && {
          actualBaseAmountMinor: opts.actualBaseAmountMinor,
        }),
        ...(excludeFromBudget && { excludeFromBudget: true }),
        subscriptionId: existing.id,
        tags: ["subscription"],
      }
    : {
        type: "EXPENSE",
        entryDate,
        description,
        paymentAccountId: existing.paymentAccountId,
        expenseAccountId: existing.expenseAccountId,
        amountMinor: chargeAmount,
        ...(opts.fxRate !== undefined && { fxRate: opts.fxRate }),
        ...(excludeFromBudget && { excludeFromBudget: true }),
        subscriptionId: existing.id,
        tags: ["subscription"],
      };

  // Resolve FX outside SQLite transactions (strict Topaz invariant)
  await prepareIntent(db, intent);

  const nextBillingDate = advanceBillingDate(
    existing.nextBillingDate,
    existing.billingCycle,
    existing.cycleMonths,
  );

  const posted = db.transaction(
    (tx) => {
      const result = postIntent(tx, intent);
      const nextStatus = existing.status === "TRIAL" ? "ACTIVE" : existing.status;
      tx.update(subscriptions)
        .set({
          nextBillingDate,
          lastBilledDate: entryDate,
          lastBilledEntryId: result.entryId,
          status: nextStatus,
        })
        .where(eq(subscriptions.id, existing.id))
        .run();
      return result;
    },
    { behavior: "immediate" },
  );

  const updated = db.select().from(subscriptions).where(eq(subscriptions.id, existing.id)).get()!;
  const acctRows = db.select({ id: accounts.id, name: accounts.name }).from(accounts).all();
  const names = new Map(acctRows.map((a) => [a.id, a.name]));
  return {
    entryId: posted.entryId,
    subscription: enrichSubscription(db, updated, names, baseCurrency, asOfDate),
  };
}

export function skipSubscriptionCycle(db: DB, id: string, asOfDate: string = ledgerDate()): SubscriptionView {
  const existing = db.select().from(subscriptions).where(eq(subscriptions.id, id)).get();
  if (!existing) throw new NotFound("Subscription does not exist");
  requireThat(existing.status !== "CANCELLED", "Cannot skip a cancelled subscription");

  const nextBillingDate = advanceBillingDate(
    existing.nextBillingDate,
    existing.billingCycle,
    existing.cycleMonths,
  );
  const updated = db
    .update(subscriptions)
    .set({ nextBillingDate })
    .where(eq(subscriptions.id, existing.id))
    .returning()
    .get()!;

  const baseCurrency = getBaseCurrency(db);
  const acctRows = db.select({ id: accounts.id, name: accounts.name }).from(accounts).all();
  const names = new Map(acctRows.map((a) => [a.id, a.name]));
  return enrichSubscription(db, updated, names, baseCurrency, asOfDate);
}

export async function processDueSubscriptions(
  db: DB,
  asOfDate: string = ledgerDate(),
): Promise<{ chargedCount: number; entryIds: string[]; errors: { id: string; name: string; error: string }[] }> {
  validDate(asOfDate);
  const dueSubs = db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.status, "ACTIVE"),
        eq(subscriptions.autoPost, true),
        lte(subscriptions.nextBillingDate, asOfDate),
      ),
    )
    .orderBy(asc(subscriptions.nextBillingDate))
    .all();

  const entryIds: string[] = [];
  const errors: { id: string; name: string; error: string }[] = [];

  for (const sub of dueSubs) {
    let cursor = sub;
    for (let guard = 0; guard < 24 && cursor.nextBillingDate <= asOfDate; guard++) {
      try {
        const res = await recordSubscriptionCharge(db, cursor.id, {}, asOfDate);
        entryIds.push(res.entryId);
        cursor = res.subscription;
      } catch (err) {
        errors.push({
          id: cursor.id,
          name: cursor.name,
          error: err instanceof Error ? err.message : String(err),
        });
        break;
      }
    }
  }

  return { chargedCount: entryIds.length, entryIds, errors };
}
