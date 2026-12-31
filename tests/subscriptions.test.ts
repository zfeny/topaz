import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { exchangeRates, journalEntries } from "../src/db/schema";
import { getFireSummary } from "../src/engine/fire";
import { postIntent } from "../src/engine/intents";
import { seedDefaultAccounts } from "../src/engine/seed";
import {
  advanceBillingDate,
  createSubscription,
  getSubscriptionSummary,
  isAmortizedCycle,
  listSubscriptions,
  processDueSubscriptions,
  recordSubscriptionCharge,
  skipSubscriptionCycle,
} from "../src/engine/subscriptions";
import { exportLedger, restoreLedger } from "../src/queries";

function makeTestApp() {
  const db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  const app = createApp(db);
  return { db, app };
}

describe("Recurring subscriptions & fixed monthly burn", () => {
  test("advanceBillingDate clamps month-ends and handles weekly/quarterly/yearly cycles", () => {
    expect(advanceBillingDate("2026-01-31", "MONTHLY", 1)).toBe("2026-02-28");
    expect(advanceBillingDate("2028-01-31", "MONTHLY", 1)).toBe("2028-02-29");
    expect(advanceBillingDate("2026-01-15", "WEEKLY", 1)).toBe("2026-01-22");
    expect(advanceBillingDate("2026-01-31", "QUARTERLY", 3)).toBe("2026-04-30");
    expect(advanceBillingDate("2026-03-01", "SEMIANNUAL", 6)).toBe("2026-09-01");
    expect(advanceBillingDate("2024-02-29", "YEARLY", 12)).toBe("2025-02-28");
    expect(advanceBillingDate("2026-01-10", "CUSTOM_MONTHS", 2)).toBe("2026-03-10");

    expect(isAmortizedCycle("WEEKLY", 1)).toBe(false);
    expect(isAmortizedCycle("MONTHLY", 1)).toBe(false);
    expect(isAmortizedCycle("QUARTERLY", 3)).toBe(true);
    expect(isAmortizedCycle("SEMIANNUAL", 6)).toBe(true);
    expect(isAmortizedCycle("YEARLY", 12)).toBe(true);
    expect(isAmortizedCycle("CUSTOM_MONTHS", 1)).toBe(false);
    expect(isAmortizedCycle("CUSTOM_MONTHS", 2)).toBe(true);
  });

  test("yearly subscription posts full cashflow with excludeFromBudget=true while amortizing into monthly budget without double-counting monthly subs", async () => {
    const { db } = makeTestApp();

    const yearly = createSubscription(
      db,
      {
        name: "VPS Annual",
        amountMinor: 120_000, // ¥1,200/yr -> ¥100/mo amortized
        billingCycle: "YEARLY",
        nextBillingDate: "2026-06-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        autoPost: false,
        isEssential: true,
        status: "ACTIVE",
        notes: "Primary server",
      },
      "2026-06-01",
    );

    const monthly = createSubscription(
      db,
      {
        name: "Music Streaming",
        amountMinor: 2_500, // ¥25/mo
        billingCycle: "MONTHLY",
        nextBillingDate: "2026-06-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-04",
        autoPost: false,
        isEssential: false,
        status: "ACTIVE",
        notes: "",
      },
      "2026-06-01",
    );

    const summary = getSubscriptionSummary(db, "2026-06-01");
    expect(summary.activeCount).toBe(2);
    expect(summary.dueCount).toBe(2);
    expect(summary.totalMonthlyEquivalentMinor).toBe(12_500); // 100 + 25
    expect(summary.essentialMonthlyMinor).toBe(10_000);
    expect(summary.discretionaryMonthlyMinor).toBe(2_500);
    // Only multi-month (yearly) subscription goes into amortizedMonthlyBudgetMinor!
    expect(summary.amortizedMonthlyBudgetMinor).toBe(10_000);

    // Charge yearly -> full ¥1,200 cashflow, excludeFromBudget = true
    const yCharge = await recordSubscriptionCharge(db, yearly.id, {}, "2026-06-01");
    const yEntry = db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.id, yCharge.entryId))
      .get()!;
    expect(yEntry.excludeFromBudget).toBe(true);
    expect(yEntry.subscriptionId).toBe(yearly.id);
    expect(yEntry.entryDate).toBe("2026-06-01");
    expect(yCharge.subscription.nextBillingDate).toBe("2027-06-01");

    // Charge monthly -> ¥25 cashflow, excludeFromBudget = false
    const mCharge = await recordSubscriptionCharge(db, monthly.id, {}, "2026-06-01");
    const mEntry = db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.id, mCharge.entryId))
      .get()!;
    expect(mEntry.excludeFromBudget).toBe(false);
    expect(mEntry.subscriptionId).toBe(monthly.id);
    expect(mCharge.subscription.nextBillingDate).toBe("2026-07-01");
  });

  test("foreign-currency subscription on base-currency card resolves FX outside transaction and posts ESTIMATED", async () => {
    const { db } = makeTestApp();
    db.insert(exchangeRates)
      .values({
        date: "2026-06-01",
        fromCurrency: "USD",
        toCurrency: "CNY",
        rate: 7.2,
      })
      .run();

    const sub = createSubscription(
      db,
      {
        name: "AI Pro",
        amountMinor: 2_000, // $20.00
        currency: "USD",
        billingCycle: "MONTHLY",
        nextBillingDate: "2026-06-01",
        paymentAccountId: "credit", // CNY credit card
        expenseAccountId: "expense-05",
        autoPost: false,
        isEssential: false,
        status: "ACTIVE",
        notes: "",
      },
      "2026-06-01",
    );

    expect(sub.baseAmountMinor).toBe(14_400); // ¥144.00
    expect(sub.monthlyEquivalentMinor).toBe(14_400);

    const charged = await recordSubscriptionCharge(db, sub.id, {}, "2026-06-01");
    const entry = db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.id, charged.entryId))
      .get()!;
    expect(entry.settlementStatus).toBe("ESTIMATED");
    expect(entry.spentCurrency).toBe("USD");
    expect(entry.spentAmountMinor).toBe(2_000);
    expect(entry.subscriptionId).toBe(sub.id);
    expect(charged.subscription.nextBillingDate).toBe("2026-07-01");
  });

  test("processDueSubscriptions auto-posts only ACTIVE + autoPost due items; trial promotes on charge; skip advances without posting", async () => {
    const { db } = makeTestApp();

    const autoSub = createSubscription(
      db,
      {
        name: "Cloud Storage",
        amountMinor: 2_100,
        billingCycle: "MONTHLY",
        nextBillingDate: "2026-05-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        autoPost: true,
        isEssential: true,
        status: "ACTIVE",
        notes: "",
      },
      "2026-06-05",
    );

    const manualSub = createSubscription(
      db,
      {
        name: "Manual Sub",
        amountMinor: 5_000,
        billingCycle: "MONTHLY",
        nextBillingDate: "2026-05-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-04",
        autoPost: false,
        isEssential: false,
        status: "ACTIVE",
        notes: "",
      },
      "2026-06-05",
    );

    const trialSub = createSubscription(
      db,
      {
        name: "Trial Tool",
        amountMinor: 3_000,
        billingCycle: "MONTHLY",
        nextBillingDate: "2026-06-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-05",
        autoPost: true, // TRIAL should NOT auto-post!
        isEssential: false,
        status: "TRIAL",
        trialEndDate: "2026-06-01",
        notes: "",
      },
      "2026-06-05",
    );

    const res = await processDueSubscriptions(db, "2026-06-05");
    // autoSub catches up both May 1 and June 1 -> 2 entries
    expect(res.chargedCount).toBe(2);
    expect(res.errors).toEqual([]);

    const all = listSubscriptions(db, "2026-06-05");
    expect(all.find((s) => s.id === autoSub.id)!.nextBillingDate).toBe("2026-07-01");
    expect(all.find((s) => s.id === manualSub.id)!.nextBillingDate).toBe("2026-05-01");
    expect(all.find((s) => s.id === trialSub.id)!.status).toBe("TRIAL");

    // Manual charge on TRIAL promotes to ACTIVE
    const promoted = await recordSubscriptionCharge(db, trialSub.id, {}, "2026-06-05");
    expect(promoted.subscription.status).toBe("ACTIVE");
    expect(promoted.subscription.nextBillingDate).toBe("2026-07-01");

    // Skip advances date without posting an entry
    const countBefore = db.select().from(journalEntries).all().length;
    const skipped = skipSubscriptionCycle(db, manualSub.id, "2026-06-05");
    expect(skipped.nextBillingDate).toBe("2026-06-01");
    expect(db.select().from(journalEntries).all().length).toBe(countBefore);
  });

  test("Fixed Monthly Burn sums active asset monthly depreciation + active subscriptions; FIRE exposes discretionary subs", () => {
    const { db } = makeTestApp();

    // Purchase a ¥12,000 laptop with 12 months straight-line depreciation -> ¥1,000/mo
    postIntent(db, {
      type: "ASSET_BUY",
      entryDate: "2026-06-01",
      description: "Buy Laptop",
      paymentAccountId: "checking",
      amountMinor: 1_200_000,
      asset: {
        name: "Laptop",
        salvageValueMinor: 0,
        usefulLifeMonths: 12,
        deprMethod: "STRAIGHT_LINE",
      },
    });

    createSubscription(
      db,
      {
        name: "Internet",
        amountMinor: 10_000, // ¥100/mo essential
        billingCycle: "MONTHLY",
        nextBillingDate: "2026-06-15",
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        autoPost: true,
        isEssential: true,
        status: "ACTIVE",
        notes: "",
      },
      "2026-06-10",
    );

    createSubscription(
      db,
      {
        name: "Streaming Bundle",
        amountMinor: 60_000, // ¥600/yr -> ¥50/mo discretionary amortized
        billingCycle: "YEARLY",
        nextBillingDate: "2026-12-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-04",
        autoPost: false,
        isEssential: false,
        status: "ACTIVE",
        notes: "",
      },
      "2026-06-10",
    );

    const subSummary = getSubscriptionSummary(db, "2026-06-10");
    expect(subSummary.monthlyDepreciationMinor).toBe(100_000); // ¥1,000/mo
    expect(subSummary.totalMonthlyEquivalentMinor).toBe(15_000); // ¥150/mo
    expect(subSummary.fixedMonthlyBurnMinor).toBe(115_000); // ¥1,150/mo

    const fire = getFireSummary(db, "2026-06-10");
    expect(fire.subscriptions.activeCount).toBe(2);
    expect(fire.subscriptions.essentialMonthlyMinor).toBe(10_000);
    expect(fire.subscriptions.discretionaryMonthlyMinor).toBe(5_000);
    expect(fire.subscriptions.amortizedMonthlyBudgetMinor).toBe(5_000);
  });

  test("API routes + backup/restore round-trip preserve subscriptions and accept legacy snapshots without subscriptions", async () => {
    const { db, app } = makeTestApp();

    const createdRes = await app.request("/api/subscriptions?asOfDate=2026-06-01", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Domain Renewal",
        amountMinor: 9_600,
        billingCycle: "YEARLY",
        nextBillingDate: "2026-06-01",
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        isEssential: true,
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { id: string; isAmortized: boolean };
    expect(created.isAmortized).toBe(true);

    const listRes = await app.request("/api/subscriptions?asOfDate=2026-06-01");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: { id: string }[];
      summary: { activeCount: number; amortizedMonthlyBudgetMinor: number };
    };
    expect(listBody.items.length).toBe(1);
    expect(listBody.summary.activeCount).toBe(1);
    expect(listBody.summary.amortizedMonthlyBudgetMinor).toBe(800);

    const patchRes = await app.request(`/api/subscriptions/${created.id}?asOfDate=2026-06-01`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes: "Cloudflare Registrar" }),
    });
    expect(patchRes.status).toBe(200);

    const chargeRes = await app.request(`/api/subscriptions/${created.id}/charge?asOfDate=2026-06-01`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(chargeRes.status).toBe(201);

    // Export & restore into a brand new DB
    const snap = exportLedger(db);
    expect(snap.subscriptions.length).toBe(1);
    expect(snap.subscriptions[0]!.notes).toBe("Cloudflare Registrar");

    const db2 = openDatabase(":memory:");
    restoreLedger(db2, snap);
    expect(listSubscriptions(db2, "2026-06-01").length).toBe(1);

    // Legacy snapshot without `subscriptions` field still restores cleanly
    const legacySnap = { ...snap } as Record<string, unknown>;
    delete legacySnap.subscriptions;
    const db3 = openDatabase(":memory:");
    restoreLedger(db3, legacySnap as typeof snap);
    expect(listSubscriptions(db3, "2026-06-01")).toEqual([]);
  });
});
