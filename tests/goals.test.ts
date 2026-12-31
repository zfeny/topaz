import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { accounts, journalEntries, postings } from "../src/db/schema";
import { processDepreciation } from "../src/engine/depreciation";
import { getFireSummary, updateFirePlan } from "../src/engine/fire";
import { addGoalEvent, createGoal, deleteGoalEvent, fulfillGoal, listGoals } from "../src/engine/goals";
import { postIntent } from "../src/engine/intents";
import { deleteJournalEntry } from "../src/engine/ledger";
import { seedDefaultAccounts } from "../src/engine/seed";
import { exportLedger, restoreLedger } from "../src/queries";

let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  app = createApp(db);
});

afterEach(() => {
  db.$client.close();
});

async function req(path: string, init?: RequestInit) {
  const res = await app.request(path, init);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

describe("v0.3.0: FIRE retirement milestones & sinking funds", () => {
  test("FIRE summary computes accrual burn, excludes fixed assets, deducts sinking funds and projects Coast/Standard FIRE", () => {
    // Seed 3 months of activity: 2026-01..2026-03
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening bank",
      accountId: "checking",
      amountMinor: 50_000_000, // 500k CNY
    });
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening invest",
      accountId: "investment",
      amountMinor: 100_000_000, // 1,000k CNY
    });
    // Buy a fixed asset (12k CNY, 12 months straight-line => 1k/mo depreciation)
    const { assetId } = postIntent(db, {
      type: "ASSET_BUY",
      entryDate: "2026-01-05",
      description: "Workstation",
      paymentAccountId: "checking",
      amountMinor: 1_200_000,
      asset: {
        name: "Workstation",
        usefulLifeMonths: 12,
        salvageValueMinor: 0,
        deprMethod: "STRAIGHT_LINE",
      },
    });
    expect(assetId).toBeTruthy();

    // 3 months of salary (30k/mo) and regular expense (9k/mo) + 1 one-off trip (6k)
    for (const m of ["2026-01", "2026-02", "2026-03"]) {
      postIntent(db, {
        type: "INCOME",
        entryDate: `${m}-10`,
        description: "Salary",
        receiptAccountId: "checking",
        incomeAccountId: "income",
        amountMinor: 3_000_000,
      });
      postIntent(db, {
        type: "EXPENSE",
        entryDate: `${m}-15`,
        description: "Living",
        paymentAccountId: "checking",
        expenseAccountId: "expense-01",
        amountMinor: 900_000,
      });
    }
    postIntent(db, {
      type: "EXPENSE",
      entryDate: "2026-02-20",
      description: "One-off trip",
      paymentAccountId: "checking",
      expenseAccountId: "expense-04",
      amountMinor: 600_000,
      excludeFromBudget: true,
    });
    processDepreciation(db, "2026-03");

    // Create an active sinking fund with 100k CNY reserved
    const pot = createGoal(
      db,
      {
        name: "Car upgrade",
        kind: "ASSET_PURCHASE",
        targetMinor: 20_000_000,
        initialAllocationMinor: 10_000_000,
        initialAllocationDate: "2026-03-01",
      },
      "2026-03-31",
    );
    expect(pot.allocatedMinor).toBe(10_000_000);

    const summary = getFireSummary(db, "2026-03-31");
    expect(summary.trailing.observedMonths).toBe(3);
    // 3 months: regular = 27k, depr = 3k => 30k / 3 * 12 = 120k/yr (excludes 6k one-off by default)
    expect(summary.trailing.regularExpenseMinor).toBe(2_700_000);
    expect(summary.trailing.depreciationMinor).toBe(300_000);
    expect(summary.trailing.extraordinaryExpenseMinor).toBe(600_000);
    expect(summary.trailing.autoAnnualExpenseMinor).toBe(12_000_000);
    // FI target at 4% SWR = 120k / 0.04 = 3,000k CNY
    expect(summary.metrics.fiTargetMinor).toBe(300_000_000);
    // Fixed net (9k CNY) MUST NOT be inside FI capital
    expect(summary.capital.fixedNetMinor).toBe(900_000);
    // Liquid = 500k - 12k + 90k - 27k - 6k = 545k; Invest = 1,000k; Sinking funds = 100k => FI capital = 1,445k
    expect(summary.capital.liquidNetWorthMinor).toBe(54_500_000);
    expect(summary.capital.investmentNetMinor).toBe(100_000_000);
    expect(summary.capital.deductedSinkingFundsMinor).toBe(10_000_000);
    expect(summary.capital.fiCapitalMinor).toBe(144_500_000);
    expect(summary.metrics.monthsToFi).not.toBeNull();
    expect(summary.metrics.monthsToFi!).toBeGreaterThan(0);

    // Enable manual override + Coast FIRE + custom milestone + disable sinking fund deduction
    updateFirePlan(db, {
      expenseMode: "MANUAL",
      manualAnnualExpenseMinor: 24_000_000, // 240k/yr
      swrBps: 400,
      expectedRealReturnBps: 500,
      savingsMode: "MANUAL",
      manualMonthlySavingsMinor: 2_000_000,
      deductSinkingFunds: false,
      currentAge: 30,
      coastTargetAge: 50,
      customMilestones: [{ id: "m1", label: "First 2M", targetMinor: 200_000_000 }],
    });
    const manual = getFireSummary(db, "2026-03-31");
    expect(manual.capital.deductedSinkingFundsMinor).toBe(0);
    expect(manual.capital.fiCapitalMinor).toBe(154_500_000);
    expect(manual.metrics.fiTargetMinor).toBe(600_000_000); // 240k / 0.04
    // Coast FIRE = 6,000k / 1.05^20 ≈ 2,261.3k
    expect(manual.metrics.coastTargetMinor).toBe(Math.round(600_000_000 / Math.pow(1.05, 20)));
    expect(manual.milestones.some((m) => m.kind === "COAST_FIRE")).toBe(true);
    expect(manual.milestones.some((m) => m.kind === "CUSTOM" && m.label === "First 2M")).toBe(true);
  });

  test("sinking funds keep zero posting pollution, enforce non-negative ledger events, and link to fixed asset wear & fulfillment", () => {
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-01-01",
      description: "Opening cash",
      accountId: "checking",
      amountMinor: 5_000_000, // 50k CNY
    });
    const buyOld = postIntent(db, {
      type: "ASSET_BUY",
      entryDate: "2026-01-10",
      description: "Old Laptop",
      paymentAccountId: "checking",
      amountMinor: 1_200_000, // 12k
      asset: {
        name: "Old Laptop",
        usefulLifeMonths: 12,
        salvageValueMinor: 0,
        deprMethod: "STRAIGHT_LINE",
      },
    });
    processDepreciation(db, "2026-04"); // 4 months => 4k accumulated depreciation

    const entryCountBefore = db.select().from(journalEntries).all().length;
    const postingCountBefore = db.select().from(postings).all().length;

    // Create linked replacement sinking fund
    const goal = createGoal(
      db,
      {
        name: "Replace Old Laptop",
        kind: "ASSET_PURCHASE",
        targetMinor: 1_500_000,
        targetDate: "2026-12-31",
        sourceAssetId: buyOld.assetId!,
        initialAllocationMinor: 500_000,
        initialAllocationDate: "2026-04-01",
      },
      "2026-04-30",
    );
    expect(goal.sourceAsset?.id).toBe(buyOld.assetId);
    expect(goal.sourceAsset?.accumulatedDepreciationMinor).toBe(400_000);
    expect(goal.sourceAsset?.estimatedReplacementMonth).toBe("2026-12");

    // Add deposit & withdrawal
    const afterDeposit = addGoalEvent(
      db,
      goal.id,
      { eventDate: "2026-04-15", deltaMinor: 600_000, note: "April save" },
      "2026-04-30",
    );
    expect(afterDeposit.allocatedMinor).toBe(1_100_000);
    expect(afterDeposit.eventCount).toBe(2);

    // Negative invariant: cannot withdraw more than allocated
    expect(() =>
      addGoalEvent(db, goal.id, { eventDate: "2026-04-20", deltaMinor: -1_200_000 }, "2026-04-30"),
    ).toThrow(/exceeds allocated/);

    const afterWithdraw = addGoalEvent(
      db,
      goal.id,
      { eventDate: "2026-04-20", deltaMinor: -900_000, note: "Partial release" },
      "2026-04-30",
    );
    expect(afterWithdraw.allocatedMinor).toBe(200_000);

    // Negative invariant: deleting a deposit that would drop balance below 0 must fail
    const bigDeposit = afterWithdraw.events.find((e) => e.deltaMinor === 600_000)!;
    expect(() => deleteGoalEvent(db, goal.id, bigDeposit.id, "2026-04-30")).toThrow(/negative/);

    // Negative invariant: zero postings / journal entries added by goal operations
    expect(db.select().from(journalEntries).all().length).toBe(entryCountBefore);
    expect(db.select().from(postings).all().length).toBe(postingCountBefore);

    // Dispose old asset -> proceeds appear on goal.sourceAsset
    postIntent(db, {
      type: "ASSET_DISPOSE",
      entryDate: "2026-05-05",
      description: "Sell Old Laptop",
      assetId: buyOld.assetId!,
      receiptAccountId: "checking",
      proceedsMinor: 300_000,
    });
    const afterSell = listGoals(db, "2026-05-10").goals.find((g) => g.id === goal.id)!;
    expect(afterSell.sourceAsset?.status).toBe("DISPOSED");
    expect(afterSell.sourceAsset?.disposedProceedsMinor).toBe(300_000);

    // Buy replacement asset and fulfill goal
    const buyNew = postIntent(db, {
      type: "ASSET_BUY",
      entryDate: "2026-05-10",
      description: "New Laptop",
      paymentAccountId: "checking",
      amountMinor: 1_500_000,
      asset: {
        name: "New Laptop",
        usefulLifeMonths: 36,
        salvageValueMinor: 200_000,
        deprMethod: "STRAIGHT_LINE",
      },
    });
    const fulfilled = fulfillGoal(
      db,
      goal.id,
      { fulfilledDate: "2026-05-10", entryId: buyNew.entryId, assetId: buyNew.assetId },
      "2026-05-10",
    );
    expect(fulfilled.status).toBe("FULFILLED");
    expect(fulfilled.fulfilledAsset?.id).toBe(buyNew.assetId);
    // Historical events preserved, but reserved pool drops to 0 once fulfilled
    expect(fulfilled.eventCount).toBe(3);
    const overviewAfterFulfill = listGoals(db, "2026-05-10");
    expect(overviewAfterFulfill.summary.totalReservedMinor).toBe(0);
    expect(overviewAfterFulfill.summary.fulfilledCount).toBe(1);

    // Negative invariant (FK safety): deleting the purchased asset's entry must succeed via ON DELETE SET NULL
    deleteJournalEntry(db, buyNew.entryId);
    const afterDeleteEntry = listGoals(db, "2026-05-10").goals.find((g) => g.id === goal.id)!;
    expect(afterDeleteEntry.fulfilledEntryId).toBeNull();
    expect(afterDeleteEntry.fulfilledAssetId).toBeNull();
  });

  test("HTTP API, JSON backup/restore round-trip, and legacy v0.2 backup compatibility", async () => {
    const patchRes = await req("/api/fire/plan", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expenseMode: "MANUAL",
        manualAnnualExpenseMinor: 18_000_000,
        swrBps: 350,
        customMilestones: [{ id: "m-half", label: "Halfway", targetMinor: 250_000_000 }],
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.json.swrBps).toBe(350);

    const createRes = await req("/api/goals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Japan Trip",
        kind: "EXPENSE",
        targetMinor: 2_000_000,
        targetDate: "2026-11-01",
        initialAllocationMinor: 500_000,
        initialAllocationDate: "2026-06-01",
      }),
    });
    expect(createRes.status).toBe(201);
    const goalId = createRes.json.id;

    const evRes = await req(`/api/goals/${goalId}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventDate: "2026-06-15", deltaMinor: 250_000, note: "Bonus" }),
    });
    expect(evRes.status).toBe(201);
    expect(evRes.json.allocatedMinor).toBe(750_000);

    const ovRes = await req("/api/goals/overview?asOfDate=2026-06-30");
    expect(ovRes.status).toBe(200);
    expect(ovRes.json.fire.plan.swrBps).toBe(350);
    expect(ovRes.json.goals.summary.totalReservedMinor).toBe(750_000);

    // Export and restore into a fresh DB
    const snapshot = exportLedger(db);
    expect(snapshot.goals.length).toBe(1);
    expect(snapshot.goalEvents.length).toBe(2);
    expect(snapshot.firePlan.swrBps).toBe(350);

    const db2 = openDatabase(":memory:");
    try {
      const restored = restoreLedger(db2, snapshot);
      expect(restored.counts.goals).toBe(1);
      expect(restored.counts.goalEvents).toBe(2);
      const restoredOverview = listGoals(db2, "2026-06-30");
      expect(restoredOverview.summary.totalReservedMinor).toBe(750_000);
      expect(getFireSummary(db2, "2026-06-30").plan.swrBps).toBe(350);

      // Legacy v0.2 snapshot without firePlan / goals / goalEvents restores cleanly
      const { firePlan: _f, goals: _g, goalEvents: _e, ...legacySnapshot } = snapshot;
      const legacyRestored = restoreLedger(db2, legacySnapshot);
      expect(legacyRestored.counts.goals).toBe(0);
      expect(listGoals(db2, "2026-06-30").goals.length).toBe(0);
      expect(getFireSummary(db2, "2026-06-30").plan.swrBps).toBe(400);
    } finally {
      db2.$client.close();
    }
  });

  test("CLI `topaz goals --as-of` fetches FIRE & sinking funds overview over HTTP", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    try {
      const child = Bun.spawn(
        [process.execPath, "src/cli.ts", "--url", server.url.href, "--json", "goals", "--as-of", "2026-06-30"],
        { cwd: `${import.meta.dir}/..`, stdout: "pipe", stderr: "pipe" },
      );
      const out = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      const parsed = JSON.parse(out);
      expect(parsed.fire.asOfDate).toBe("2026-06-30");
      expect(parsed.goals.summary.activeCount).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test("v0.3.1: layered capital splits locked/excluded liquid vs invest, and enableMcp=false disables /mcp", async () => {
    // Locked non-liquid saving (e.g., Housing Fund)
    db.insert(accounts)
      .values({
        id: "housing-fund",
        name: "Housing Fund",
        rootType: "ASSET",
        subtype: "SAVING",
        currency: "CNY",
        includeInLiquid: false,
      })
      .run();
    // Investment account + excluded speculative investment
    db.insert(accounts)
      .values([
        {
          id: "core-etf",
          name: "Core ETF",
          rootType: "ASSET",
          subtype: "INVESTMENT",
          currency: "CNY",
          includeInLiquid: false,
        },
        {
          id: "tactical-sleeve",
          name: "Tactical Sleeve",
          rootType: "ASSET",
          subtype: "INVESTMENT",
          currency: "CNY",
          includeInLiquid: false,
        },
      ])
      .run();

    postIntent(db, { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-01-01", description: "Bank", accountId: "checking", amountMinor: 12_000_000 });
    postIntent(db, { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-01-01", description: "Cash", accountId: "cash", amountMinor: 3_000_000 });
    postIntent(db, { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-01-01", description: "Housing Fund", accountId: "housing-fund", amountMinor: 5_000_000 });
    postIntent(db, { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-01-01", description: "ETF", accountId: "core-etf", amountMinor: 20_000_000 });
    postIntent(db, { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-01-01", description: "Tactical", accountId: "tactical-sleeve", amountMinor: 4_000_000 });

    createGoal(
      db,
      {
        name: "Laptop Pot",
        kind: "ASSET_PURCHASE",
        targetMinor: 2_000_000,
        initialAllocationMinor: 1_000_000,
        initialAllocationDate: "2026-02-01",
      },
      "2026-06-30",
    );

    updateFirePlan(db, {
      expenseMode: "MANUAL",
      manualAnnualExpenseMinor: 12_000_000, // 1_000_000 / mo
      excludedAccountIds: ["cash", "tactical-sleeve"],
      deductSinkingFunds: true,
    });

    const summary = getFireSummary(db, "2026-06-30");
    expect(summary.capital.lockedNonLiquidMinor).toBe(5_000_000);
    expect(summary.capital.excludedLiquidMinor).toBe(3_000_000);
    expect(summary.capital.excludedInvestmentMinor).toBe(4_000_000);
    expect(summary.capital.excludedAccountsMinor).toBe(7_000_000);
    // Usable liquid = (12M + 3M) - 3M excluded - 1M sinking fund = 11M -> 11.0 mo
    expect(summary.capital.usableLiquidMinor).toBe(11_000_000);
    expect(summary.capital.usableInvestmentMinor).toBe(20_000_000);
    expect(summary.capital.fiCapitalMinor).toBe(31_000_000);
    expect(summary.metrics.liquidRunwayMonths).toBeCloseTo(11.0, 5);

    // Optional MCP disable check
    const noMcpApp = createApp(db, { enableMcp: false });
    const mcpRes = await noMcpApp.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(mcpRes.status).toBe(404);
    const apiRes = await noMcpApp.fetch(new Request("http://localhost/api/goals/overview?asOfDate=2026-06-30"));
    expect(apiRes.status).toBe(200);
  });

  test("v0.3.1: customizable hidden built-in milestones and switchable FX providers (fawaz, custom, manual)", async () => {
    updateFirePlan(db, {
      expenseMode: "MANUAL",
      manualAnnualExpenseMinor: 12_000_000,
      primaryMilestoneId: "custom:m-500k",
      hiddenBuiltInMilestones: ["EMERGENCY_6M", "LEAN_FIRE"],
      customMilestones: [{ id: "m-500k", label: "500k Freedom Buffer", targetMinor: 50_000_000 }],
    });
    const fire = getFireSummary(db, "2026-06-30");
    expect(fire.plan.primaryMilestoneId).toBe("custom:m-500k");
    const kinds = fire.milestones.map((m) => m.kind);
    expect(kinds).not.toContain("EMERGENCY_6M");
    expect(kinds).not.toContain("LEAN_FIRE");
    expect(kinds).toContain("STANDARD_FIRE");
    expect(kinds).toContain("CUSTOM");

    // Manual FX mode blocks network fetches cleanly
    const patchManual = await app.fetch(
      new Request("http://localhost/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fxProvider: "MANUAL" }),
      }),
    );
    expect(patchManual.status).toBe(200);
    const manualRate = await app.fetch(new Request("http://localhost/api/fx/rate?currency=USD&date=2026-06-30"));
    expect(manualRate.status).toBe(503);

    // Custom FX URL serving Currency-API format works over loopback
    const fxServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json({
          date: "2026-06-30",
          cny: { usd: 0.14, thb: 5.0 },
        }),
    });
    try {
      const patchCustom = await app.fetch(
        new Request("http://localhost/api/settings", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fxProvider: "CUSTOM", fxCustomUrl: fxServer.url.href }),
        }),
      );
      expect(patchCustom.status).toBe(200);
      const customRate = await app.fetch(new Request("http://localhost/api/fx/rate?currency=USD&date=2026-06-30"));
      expect(customRate.status).toBe(200);
      const customBody = (await customRate.json()) as { rate: number };
      expect(customBody.rate).toBeCloseTo(1 / 0.14, 5);
    } finally {
      fxServer.stop(true);
    }
  });
});
