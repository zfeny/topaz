import { version } from "../package.json";
import { eq } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { DB } from "./db/types";
import {
  accounts,
  cardTemplates,
  cashflowTypes,
  goalKinds,
  goalStatuses,
  intentTypes,
  journalEntries,
  methods,
  postings,
  rootTypes,
  subscriptionCycles,
  subscriptionStatuses,
  subtypes,
} from "./db/schema";
import { processDepreciation } from "./engine/depreciation";
import { DomainError, getAccount, getBaseCurrency, ledgerDate, NotFound, requireThat } from "./engine/domain";
import { firePlanPatchSchema, firePlanSchema, getFirePlan, getFireSummary, updateFirePlan } from "./engine/fire";
import { cacheTable, fxProviders, FxUnavailable, prepareIntent, resolveRate } from "./engine/fx";
import { addGoalEvent, createGoal, deleteGoal, deleteGoalEvent, fulfillGoal, listGoals, updateGoal } from "./engine/goals";
import { postIntent, setEntryBudgetExclusion, settleEntry, type Intent } from "./engine/intents";
import { deleteJournalEntry, replaceJournalEntry } from "./engine/ledger";
import { getAccrualReport, getBalanceSheet, getCashflowReport, getPeriodReport } from "./engine/reports";
import {
  chargeSubscriptionSchema,
  createSubscription,
  createSubscriptionSchema,
  deleteSubscription,
  getSubscriptionSummary,
  listSubscriptions,
  processDueSubscriptions,
  recordSubscriptionCharge,
  skipSubscriptionCycle,
  updateSubscription,
  updateSubscriptionSchema,
} from "./engine/subscriptions";
import { liquidTypes, roots, seedDefaultAccounts } from "./engine/seed";
import { date, disposal, entryFilters, entryLimit, entryOffset, id, intentSchema, month, name, range } from "./inputs";
import {
  bootstrap,
  exportLedger,
  exportLedgerInTx,
  getSyncMetadata,
  getUserSettings,
  listAccounts,
  listAssets,
  listEntries,
  restoreLedger,
  restoreLedgerInTx,
  setSyncMetadata,
  updateUserSettings,
  validateLedgerSnapshot,
} from "./queries";
import { isValidCurrency } from "./shared/money";
import { canonicalSnapshotJson, isFreshEmptyLedger, snapshotHash, type RemoteSyncMeta } from "./sync/canonical";
import { sha256Hex } from "./sync/crypto";

const queryInteger = z.string().regex(/^\d+$/).transform(Number);
const entriesQuery = z.strictObject({
  ...entryFilters,
  limit: queryInteger.pipe(entryLimit).optional(),
  offset: queryInteger.pipe(entryOffset).optional(),
});
const reversal = z.strictObject({ reverseDisposal: z.enum(["true", "false"]).optional() });

export const backupSnapshotSchema = z.object({
  exportedAt: z.string().optional(),
  baseCurrency: z.string().regex(/^[A-Z]{3}$/).refine(isValidCurrency, "Invalid ISO-4217 currency code").optional(),
  accounts: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    parentId: z.string().nullable().optional(),
    rootType: z.enum(rootTypes),
    subtype: z.enum(subtypes),
    currency: z.string().regex(/^[A-Z]{3}$/),
    cardTemplate: z.enum(cardTemplates).optional(),
    fxMarkupBps: z.int().nonnegative().optional(),
    walletGroup: z.string().nullable().optional(),
    includeInLiquid: z.boolean(),
    isArchived: z.boolean().optional(),
    createdAt: z.string().optional(),
  })),
  entries: z.array(z.object({
    id: z.string().min(1),
    entryDate: date,
    description: z.string(),
    intentType: z.enum(intentTypes),
    cashflowType: z.enum(cashflowTypes),
    settlementStatus: z.enum(["SETTLED", "ESTIMATED"]).optional(),
    spentCurrency: z.string().nullable().optional(),
    spentAmountMinor: z.int().nullable().optional(),
    excludeFromBudget: z.boolean().optional(),
    subscriptionId: z.string().nullable().optional(),
    sourceIntentJson: z.string(),
    tags: z.string().optional(),
    createdAt: z.string().optional(),
  })),
  postings: z.array(z.object({
    id: z.string().min(1),
    entryId: z.string().min(1),
    accountId: z.string().min(1),
    origCurrency: z.string().regex(/^[A-Z]{3}$/),
    origAmount: z.int(),
    fxRate: z.number().positive(),
    baseAmount: z.int(),
  })),
  assets: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    origAccountId: z.string().min(1),
    deprAccountId: z.string().min(1),
    purchaseDate: date,
    purchasePriceMinor: z.int().positive(),
    salvageValueMinor: z.int().nonnegative(),
    usefulLifeMonths: z.int().positive(),
    deprMethod: z.enum(methods),
    status: z.enum(["ACTIVE", "IDLE", "DISPOSED"]),
    disposedDate: date.nullable().optional(),
    disposedProceedsMinor: z.int().nullable().optional(),
    lastDeprMonth: month.nullable().optional(),
    createdAt: z.string().optional(),
    preDisposalMonth: month.nullable().optional(),
    preDisposalStatus: z.enum(["ACTIVE", "IDLE"]).nullable().optional(),
  })),
  fxRates: z.array(z.object({
    date,
    fromCurrency: z.string().regex(/^[A-Z]{3}$/),
    toCurrency: z.string().regex(/^[A-Z]{3}$/),
    rate: z.number().positive(),
  })),
  settings: z.object({
    baseCurrency: z.string().regex(/^[A-Z]{3}$/).refine(isValidCurrency, "Invalid ISO-4217 currency code").optional(),
    monthlyBudgetMinor: z.int().nonnegative().optional(),
    defaultPaymentAccountId: z.string().optional(),
    defaultDepreciationMethod: z.enum(["STRAIGHT_LINE", "SYD"]).optional(),
    fxProvider: z.enum(fxProviders).optional(),
    fxCustomUrl: z.string().max(500).optional(),
  }).optional(),
  firePlan: firePlanSchema.optional(),
  goals: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    kind: z.enum(goalKinds),
    targetMinor: z.int().positive(),
    targetDate: date.nullable().optional(),
    status: z.enum(goalStatuses).optional(),
    sourceAssetId: z.string().nullable().optional(),
    fulfilledEntryId: z.string().nullable().optional(),
    fulfilledAssetId: z.string().nullable().optional(),
    fulfilledDate: date.nullable().optional(),
    notes: z.string().optional(),
    createdAt: z.string().optional(),
  })).optional(),
  goalEvents: z.array(z.object({
    id: z.string().min(1),
    goalId: z.string().min(1),
    eventDate: date,
    deltaMinor: z.int().refine(v => v !== 0, "Delta must be non-zero"),
    note: z.string().optional(),
    linkedEntryId: z.string().nullable().optional(),
    createdAt: z.string().optional(),
  })).optional(),
  subscriptions: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    amountMinor: z.int().positive(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    billingCycle: z.enum(subscriptionCycles),
    cycleMonths: z.int().min(1).max(120),
    nextBillingDate: date,
    lastBilledDate: date.nullable().optional(),
    lastBilledEntryId: z.string().nullable().optional(),
    paymentAccountId: z.string().min(1),
    expenseAccountId: z.string().min(1),
    autoPost: z.boolean().optional(),
    isEssential: z.boolean().optional(),
    status: z.enum(subscriptionStatuses).optional(),
    trialEndDate: date.nullable().optional(),
    notes: z.string().optional(),
    createdAt: z.string().optional(),
  })).optional(),
});

export async function jsonBody(c: Context) {
  requireThat(
    c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() === "application/json",
    "Expected application/json",
  );
  try {
    return await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new DomainError("Invalid JSON body");
    throw error;
  }
}

export function attachApiErrorHandler(app: Hono) {
  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: "Invalid input", issues: err.issues }, 400);
    if (err instanceof FxUnavailable) return c.json({ error: err.message }, 503);
    if (err instanceof DomainError) return c.json({ error: err.message }, err instanceof NotFound ? 404 : 400);
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
}

// Pure Web-Standard /api/* routes shared identically by the Bun server, static browser Demo, and Android local runtime.
export function registerApiRoutes(app: Hono, db: DB) {
  app.get("/api/health", c => c.json({ ok: true, version }));
  app.get("/api/bootstrap", c => {
    const input = z.strictObject({ month, asOfDate: date }).parse(c.req.query());
    return c.json(bootstrap(db, input.month, input.asOfDate));
  });
  app.get("/api/accounts", c => c.json(listAccounts(db)));
  app.post("/api/accounts", async c => {
    const baseCurrency = getBaseCurrency(db);
    const currencyCode = z.string().regex(/^[A-Z]{3}$/).refine(isValidCurrency, "Invalid ISO-4217 currency code");
    const common = { name, subtype: z.enum(subtypes), parentId: id.optional(), includeInLiquid: z.boolean().optional() };
    const input = z.union([
      z.strictObject({ ...common, cardTemplate: z.literal("SINGLE").optional(), currency: currencyCode }),
      z.strictObject({
        ...common,
        cardTemplate: z.enum(["GLOBAL_CNY", "GLOBAL_BASE"]),
        currency: currencyCode.optional(),
        fxMarkupBps: z.int().nonnegative().default(0),
      }),
      z.strictObject({
        ...common,
        cardTemplate: z.literal("MULTI_POCKET"),
        currencies: z.array(currencyCode).nonempty(),
        walletGroup: z.string().trim().min(1),
      }),
    ]).parse(await jsonBody(c));
    const rootType = roots[input.subtype];
    requireThat(
      [...liquidTypes, "LOAN", "INVESTMENT", "RECEIVABLE", "OPERATING_EXPENSE", "OPERATING_INCOME"].includes(input.subtype),
      "System and fixed-asset accounts are managed by the ledger",
    );
    if (input.parentId) {
      const parent = getAccount(db, input.parentId);
      requireThat(
        parent.rootType === rootType && !parent.isArchived && !["FIXED_ORIG", "FIXED_DEPR"].includes(parent.subtype),
        "Invalid parent account",
      );
    }
    const liquid = liquidTypes.includes(input.subtype);
    requireThat(liquid || !input.includeInLiquid, "Only cash, bank and credit accounts can be liquid");
    const fields = { rootType, includeInLiquid: input.includeInLiquid ?? liquid };
    if (input.cardTemplate === "MULTI_POCKET") {
      const { currencies, ...wallet } = input;
      requireThat(new Set(currencies).size === currencies.length, "Duplicate wallet currency");
      requireThat(liquid || ["INVESTMENT", "RECEIVABLE"].includes(input.subtype), "Choose a financial wallet account");
      const rows = db.transaction(tx => {
        requireThat(
          !tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.walletGroup, wallet.walletGroup)).get(),
          "Wallet group already exists",
        );
        return tx.insert(accounts).values(currencies.map(currency => ({ ...wallet, ...fields, currency }))).returning().all();
      }, { behavior: "immediate" });
      return c.json(rows, 201);
    }
    if (input.cardTemplate === "GLOBAL_CNY" || input.cardTemplate === "GLOBAL_BASE") {
      const cardCurrency = input.currency ?? baseCurrency;
      requireThat(liquid && cardCurrency === baseCurrency, `Choose a ${baseCurrency} payment account`);
      return c.json(db.insert(accounts).values({ ...input, currency: cardCurrency, ...fields }).returning().get(), 201);
    }
    return c.json(db.insert(accounts).values({ ...input, currency: input.currency ?? baseCurrency, ...fields }).returning().get(), 201);
  });
  app.patch("/api/accounts/:id", async c => {
    const baseCurrency = getBaseCurrency(db);
    const input = z.strictObject({
      name: name.optional(),
      parentId: id.nullable().optional(),
      cardTemplate: z.enum(["SINGLE", "GLOBAL_CNY", "GLOBAL_BASE"]).optional(),
      fxMarkupBps: z.int().nonnegative().optional(),
      includeInLiquid: z.boolean().optional(),
      isArchived: z.boolean().optional(),
    }).parse(await jsonBody(c));
    const account = getAccount(db, c.req.param("id"));
    requireThat(Object.keys(input).length > 0, "Provide at least one account field");
    if (input.parentId !== undefined && input.parentId !== null) {
      requireThat(input.parentId !== account.id, "An account cannot be its own parent");
      const parent = getAccount(db, input.parentId);
      requireThat(
        parent.rootType === account.rootType && !parent.isArchived && !["FIXED_ORIG", "FIXED_DEPR"].includes(parent.subtype),
        "Invalid parent account",
      );
      requireThat(parent.parentId !== account.id, "Parent relationship cannot form a cycle");
    }
    if (input.includeInLiquid !== undefined) {
      requireThat(
        liquidTypes.includes(account.subtype) || !input.includeInLiquid,
        "Only cash, bank and credit accounts can be liquid",
      );
    }
    if (input.isArchived !== undefined) {
      requireThat(
        !["OPENING_EQUITY", "DEPRECIATION_EXP", "DISPOSAL_PNL", "UNREALIZED_PNL", "FIXED_ORIG", "FIXED_DEPR"].includes(account.subtype),
        "The ledger manages archive status for system and fixed-asset accounts",
      );
    }
    if (input.cardTemplate !== undefined || input.fxMarkupBps !== undefined) {
      requireThat(
        account.walletGroup === null && liquidTypes.includes(account.subtype),
        "Card settings require a payment account outside a wallet group",
      );
    }
    if (input.cardTemplate === "GLOBAL_CNY" || input.cardTemplate === "GLOBAL_BASE") {
      requireThat(account.currency === baseCurrency, `Choose a ${baseCurrency} payment account`);
    }
    const updated = db.update(accounts).set(input).where(eq(accounts.id, account.id)).returning().get();
    return c.json(updated);
  });
  app.delete("/api/accounts/:id", c => {
    const account = getAccount(db, c.req.param("id"));
    requireThat(
      !["OPENING_EQUITY", "DEPRECIATION_EXP", "DISPOSAL_PNL", "UNREALIZED_PNL", "FIXED_ORIG", "FIXED_DEPR"].includes(account.subtype),
      "System and fixed-asset accounts cannot be deleted",
    );
    const hasPostings = Boolean(db.select({ id: postings.id }).from(postings).where(eq(postings.accountId, account.id)).limit(1).get());
    requireThat(!hasPostings, "Account has ledger entries; archive it instead");
    const hasChildren = Boolean(db.select({ id: accounts.id }).from(accounts).where(eq(accounts.parentId, account.id)).limit(1).get());
    requireThat(!hasChildren, "Account has child accounts; reassign or remove them first");
    db.delete(accounts).where(eq(accounts.id, account.id)).run();
    return c.body(null, 204);
  });
  app.post("/api/seed", c => {
    seedDefaultAccounts(db);
    return c.json(listAccounts(db));
  });
  app.get("/api/fx/rate", async c => {
    const input = z.strictObject({
      currency: z.string().regex(/^[A-Z]{3}$/),
      date,
      refresh: z.enum(["1", "true", "0", "false"]).optional(),
    }).parse(c.req.query());
    const refresh = input.refresh === "1" || input.refresh === "true";
    return c.json(await resolveRate(db, input.currency, input.date, undefined, { refresh }));
  });

  // A failed post or replacement must roll back its staged FX table, too.
  async function writeIntent(intent: Intent, entryId?: string, reverseDisposal = false) {
    const { table } = await prepareIntent(db, intent);
    return db.transaction(tx => {
      if (table) cacheTable(tx, table);
      if (entryId === undefined) return postIntent(tx, intent);
      return replaceJournalEntry(tx, entryId, (inner, previous) => {
        const baseCurrency = getBaseCurrency(inner);
        if (
          previous.settlementStatus === "SETTLED" &&
          previous.spentCurrency &&
          "paymentAccountId" in intent &&
          intent.spentCurrency &&
          intent.spentCurrency !== baseCurrency
        ) {
          requireThat(intent.actualBaseAmountMinor !== undefined, `Include the actual ${baseCurrency} amount when editing a settled purchase`);
        }
        return postIntent(inner, intent, entryId);
      }, reverseDisposal);
    }, { behavior: "immediate" });
  }

  app.post("/api/intents", async c => c.json(await writeIntent(intentSchema.parse(await jsonBody(c))), 201));
  app.post("/api/intents/batch", async c => {
    const { items } = z.strictObject({
      items: z.array(intentSchema).min(1).max(500),
    }).parse(await jsonBody(c));
    const preparedTables: Awaited<ReturnType<typeof prepareIntent>>["table"][] = [];
    for (let i = 0; i < items.length; i++) {
      try {
        const { table } = await prepareIntent(db, items[i]!);
        if (table) preparedTables.push(table);
      } catch (err) {
        if (err instanceof FxUnavailable) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        throw new DomainError(`Row ${i + 1}: ${msg}`);
      }
    }
    const results = db.transaction(tx => {
      for (const table of preparedTables) {
        if (table) cacheTable(tx, table);
      }
      const created: ReturnType<typeof postIntent>[] = [];
      for (let i = 0; i < items.length; i++) {
        try {
          created.push(postIntent(tx, items[i]!));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new DomainError(`Row ${i + 1}: ${msg}`);
        }
      }
      return created;
    }, { behavior: "immediate" });
    return c.json({ count: results.length, entries: results }, 201);
  });
  app.get("/api/export", c => c.json(exportLedger(db)));
  app.post("/api/import", async c => {
    const payload = z.strictObject({
      confirm: z.literal(true),
      snapshot: backupSnapshotSchema,
    }).parse(await jsonBody(c));
    return c.json(restoreLedger(db, payload.snapshot));
  });

  async function buildServerSyncBundle(database: DB) {
    const { snapshot, syncMeta } = database.transaction(tx => ({
      snapshot: backupSnapshotSchema.parse(exportLedgerInTx(tx)),
      syncMeta: getSyncMetadata(tx),
    }));
    const canonical = canonicalSnapshotJson(snapshot);
    const sha256 = await sha256Hex(canonical);
    const empty = isFreshEmptyLedger(snapshot);
    const meta: RemoteSyncMeta = {
      revision: empty ? syncMeta.revision : Math.max(1, syncMeta.revision),
      snapshotSha256: sha256,
      updatedAt: syncMeta.updatedAt || snapshot.exportedAt || new Date().toISOString(),
      deviceId: syncMeta.deviceId || "server",
      entryCount: snapshot.entries.length,
      isEmpty: empty,
      serverVersion: version,
    };
    return { meta, snapshot, canonical };
  }

  app.get("/api/sync/meta", async c => {
    const { meta } = await buildServerSyncBundle(db);
    return c.json(meta);
  });

  app.get("/api/sync/snapshot", async c => {
    const { meta, snapshot } = await buildServerSyncBundle(db);
    return c.json({ meta, snapshot });
  });

  app.post("/api/sync/push", async c => {
    const payload = z.strictObject({
      expectedBaseSha256: z.string().min(1).nullable(),
      force: z.boolean().optional(),
      deviceId: z.string().min(1).max(120),
      snapshot: backupSnapshotSchema,
    }).parse(await jsonBody(c));
    validateLedgerSnapshot(payload.snapshot);

    // Pre-read snapshot & compute its SHA-256 outside SQLite transaction (Web Crypto is async),
    // then verify inside an IMMEDIATE transaction that the canonical state has not changed.
    const pre = await buildServerSyncBundle(db);
    const nowIso = new Date().toISOString();

    const txOutcome = db.transaction(tx => {
      const liveSnapshot = backupSnapshotSchema.parse(exportLedgerInTx(tx));
      const liveCanonical = canonicalSnapshotJson(liveSnapshot);
      const liveEmpty = isFreshEmptyLedger(liveSnapshot);
      const liveSyncMeta = getSyncMetadata(tx);

      if (liveCanonical !== pre.canonical) {
        return { kind: "raced" as const, liveSnapshot, liveCanonical, liveEmpty, liveSyncMeta };
      }

      if (!payload.force && !liveEmpty && pre.meta.snapshotSha256 !== payload.expectedBaseSha256) {
        return { kind: "conflict" as const, liveSnapshot, liveMeta: pre.meta };
      }

      restoreLedgerInTx(tx, payload.snapshot);
      const nextRevision = Math.max(liveSyncMeta.revision, liveEmpty ? 0 : 1) + 1;
      setSyncMetadata(tx, {
        revision: nextRevision,
        updatedAt: nowIso,
        deviceId: payload.deviceId,
      });
      const postSnapshot = backupSnapshotSchema.parse(exportLedgerInTx(tx));
      return {
        kind: "ok" as const,
        postSnapshot,
        revision: nextRevision,
        updatedAt: nowIso,
        deviceId: payload.deviceId,
      };
    }, { behavior: "immediate" });

    if (txOutcome.kind === "raced") {
      const liveSha = await sha256Hex(txOutcome.liveCanonical);
      const remoteMeta: RemoteSyncMeta = {
        revision: txOutcome.liveEmpty ? txOutcome.liveSyncMeta.revision : Math.max(1, txOutcome.liveSyncMeta.revision),
        snapshotSha256: liveSha,
        updatedAt: txOutcome.liveSyncMeta.updatedAt || nowIso,
        deviceId: txOutcome.liveSyncMeta.deviceId || "server",
        entryCount: txOutcome.liveSnapshot.entries.length,
        isEmpty: txOutcome.liveEmpty,
        serverVersion: version,
      };
      return c.json(
        { error: "Sync conflict: server ledger changed concurrently", remoteMeta, remoteSnapshot: txOutcome.liveSnapshot },
        409,
      );
    }

    if (txOutcome.kind === "conflict") {
      return c.json(
        { error: "Sync conflict: server ledger changed since last sync", remoteMeta: txOutcome.liveMeta, remoteSnapshot: txOutcome.liveSnapshot },
        409,
      );
    }

    const postSha = await snapshotHash(txOutcome.postSnapshot);
    const meta: RemoteSyncMeta = {
      revision: txOutcome.revision,
      snapshotSha256: postSha,
      updatedAt: txOutcome.updatedAt,
      deviceId: txOutcome.deviceId,
      entryCount: txOutcome.postSnapshot.entries.length,
      isEmpty: isFreshEmptyLedger(txOutcome.postSnapshot),
      serverVersion: version,
    };
    return c.json({ meta });
  });
  app.get("/api/settings", c => c.json(getUserSettings(db)));
  app.patch("/api/settings", async c => {
    const patch = z.strictObject({
      baseCurrency: z.string().regex(/^[A-Z]{3}$/).refine(isValidCurrency, "Invalid ISO-4217 currency code").optional(),
      monthlyBudgetMinor: z.int().nonnegative().optional(),
      defaultPaymentAccountId: z.string().optional(),
      defaultDepreciationMethod: z.enum(["STRAIGHT_LINE", "SYD"]).optional(),
      fxProvider: z.enum(fxProviders).optional(),
      fxCustomUrl: z.string().max(500).optional(),
    }).parse(await jsonBody(c));
    return c.json(updateUserSettings(db, patch));
  });
  app.get("/api/entries", c => {
    const opts = entriesQuery.parse(c.req.query());
    return c.json(listEntries(db, opts));
  });
  app.get("/api/entries/:id", c => {
    const entryId = c.req.param("id");
    const result = db.transaction(tx => {
      const entry = tx.select().from(journalEntries).where(eq(journalEntries.id, entryId)).get();
      if (!entry) throw new NotFound("Entry does not exist");
      return { ...entry, postings: tx.select().from(postings).where(eq(postings.entryId, entryId)).all() };
    });
    return c.json(result);
  });
  app.post("/api/entries/:id/settle", async c => {
    const { actualBaseAmountMinor } = z.strictObject({ actualBaseAmountMinor: z.int().positive() }).parse(await jsonBody(c));
    return c.json(settleEntry(db, c.req.param("id"), actualBaseAmountMinor));
  });
  app.patch("/api/entries/:id/budget", async c => {
    const { excludeFromBudget } = z.strictObject({ excludeFromBudget: z.boolean() }).parse(await jsonBody(c));
    return c.json(setEntryBudgetExclusion(db, c.req.param("id"), excludeFromBudget));
  });
  app.delete("/api/entries/:id", c => {
    deleteJournalEntry(db, c.req.param("id"), reversal.parse(c.req.query()).reverseDisposal === "true");
    return c.body(null, 204);
  });
  app.put("/api/entries/:id", async c => {
    const intent = intentSchema.parse(await jsonBody(c));
    const entryId = c.req.param("id");
    return c.json(await writeIntent(intent, entryId, reversal.parse(c.req.query()).reverseDisposal === "true"));
  });
  app.get("/api/assets", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    return c.json(listAssets(db, asOfDate));
  });
  app.post("/api/assets/:id/dispose", async c => {
    const intent = {
      ...z.strictObject(disposal).parse(await jsonBody(c)),
      type: "ASSET_DISPOSE" as const,
      assetId: c.req.param("id"),
    };
    return c.json(await writeIntent(intent), 201);
  });
  app.post("/api/assets/:id/revalue", async c => {
    const body = z.strictObject({
      entryDate: date,
      description: z.string().trim().min(1).max(160),
      targetMarketValueMinor: z.int().nonnegative(),
      tags: z.array(z.string()).optional(),
    }).parse(await jsonBody(c));
    return c.json(
      await writeIntent({
        type: "ASSET_REVALUE",
        assetId: c.req.param("id"),
        ...body,
      }),
      201,
    );
  });
  app.post("/api/assets/run-depreciation", async c => {
    const { yearMonth, dryRun } = z.strictObject({ yearMonth: month, dryRun: z.boolean().optional() }).parse(await jsonBody(c));
    return c.json(processDepreciation(db, yearMonth, dryRun));
  });
  app.get("/api/reports/cashflow", c => {
    const { fromDate, toDate } = range.parse(c.req.query());
    return c.json(getCashflowReport(db, fromDate, toDate));
  });
  app.get("/api/reports/accrual", c => {
    const { fromDate, toDate } = range.parse(c.req.query());
    return c.json(getAccrualReport(db, fromDate, toDate));
  });
  app.get("/api/reports/balance-sheet", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date }).parse(c.req.query());
    return c.json(getBalanceSheet(db, asOfDate));
  });
  app.get("/api/reports/period", c => {
    const { fromDate, toDate } = range.parse(c.req.query());
    return c.json(getPeriodReport(db, fromDate, toDate));
  });
  const defaultAsOf = () => ledgerDate();
  app.get("/api/goals/overview", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    const asOf = asOfDate ?? defaultAsOf();
    return c.json({
      fire: getFireSummary(db, asOf),
      goals: listGoals(db, asOf),
    });
  });
  app.get("/api/fire/plan", c => c.json(getFirePlan(db)));
  app.patch("/api/fire/plan", async c => {
    const patch = firePlanPatchSchema.parse(await jsonBody(c));
    return c.json(updateFirePlan(db, patch));
  });
  app.get("/api/goals", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    return c.json(listGoals(db, asOfDate ?? defaultAsOf()));
  });
  app.post("/api/goals", async c => {
    const input = z.strictObject({
      name,
      kind: z.enum(goalKinds),
      targetMinor: z.int().positive(),
      targetDate: date.nullable().optional(),
      sourceAssetId: id.nullable().optional(),
      notes: z.string().max(500).optional(),
      initialAllocationMinor: z.int().nonnegative().optional(),
      initialAllocationDate: date.optional(),
      initialAllocationNote: z.string().max(200).optional(),
      asOfDate: date.optional(),
    }).parse(await jsonBody(c));
    const { asOfDate, ...rest } = input;
    return c.json(createGoal(db, rest, asOfDate ?? defaultAsOf()), 201);
  });
  app.patch("/api/goals/:id", async c => {
    const input = z.strictObject({
      name: name.optional(),
      kind: z.enum(goalKinds).optional(),
      targetMinor: z.int().positive().optional(),
      targetDate: date.nullable().optional(),
      sourceAssetId: id.nullable().optional(),
      notes: z.string().max(500).optional(),
      status: z.enum(["ACTIVE", "CANCELLED"]).optional(),
      asOfDate: date.optional(),
    }).parse(await jsonBody(c));
    const { asOfDate, ...patch } = input;
    return c.json(updateGoal(db, c.req.param("id"), patch, asOfDate ?? defaultAsOf()));
  });
  app.delete("/api/goals/:id", c => {
    deleteGoal(db, c.req.param("id"));
    return c.body(null, 204);
  });
  app.post("/api/goals/:id/events", async c => {
    const input = z.strictObject({
      eventDate: date,
      deltaMinor: z.int().refine(v => v !== 0, "Allocation amount must be non-zero"),
      note: z.string().max(200).optional(),
      linkedEntryId: id.nullable().optional(),
      asOfDate: date.optional(),
    }).parse(await jsonBody(c));
    const { asOfDate, ...ev } = input;
    return c.json(addGoalEvent(db, c.req.param("id"), ev, asOfDate ?? defaultAsOf()), 201);
  });
  app.delete("/api/goals/:id/events/:eventId", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    return c.json(deleteGoalEvent(db, c.req.param("id"), c.req.param("eventId"), asOfDate ?? defaultAsOf()));
  });
  app.post("/api/goals/:id/fulfill", async c => {
    const input = z.strictObject({
      fulfilledDate: date,
      entryId: id.nullable().optional(),
      assetId: id.nullable().optional(),
      asOfDate: date.optional(),
    }).parse(await jsonBody(c));
    const { asOfDate, ...payload } = input;
    return c.json(fulfillGoal(db, c.req.param("id"), payload, asOfDate ?? defaultAsOf()));
  });

  app.get("/api/subscriptions", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    const asOf = asOfDate ?? defaultAsOf();
    return c.json({
      items: listSubscriptions(db, asOf),
      summary: getSubscriptionSummary(db, asOf),
    });
  });
  app.post("/api/subscriptions", async c => {
    const input = createSubscriptionSchema.parse(await jsonBody(c));
    return c.json(createSubscription(db, input, defaultAsOf()), 201);
  });
  app.patch("/api/subscriptions/:id", async c => {
    const patch = updateSubscriptionSchema.parse(await jsonBody(c));
    return c.json(updateSubscription(db, c.req.param("id"), patch, defaultAsOf()));
  });
  app.delete("/api/subscriptions/:id", c => {
    deleteSubscription(db, c.req.param("id"));
    return c.body(null, 204);
  });
  app.post("/api/subscriptions/:id/charge", async c => {
    const rawText = await c.req.text();
    const body = rawText.trim() ? chargeSubscriptionSchema.parse(JSON.parse(rawText)) : {};
    return c.json(await recordSubscriptionCharge(db, c.req.param("id"), body, defaultAsOf()), 201);
  });
  app.post("/api/subscriptions/:id/skip", c => {
    return c.json(skipSubscriptionCycle(db, c.req.param("id"), defaultAsOf()));
  });
  app.post("/api/subscriptions/process-due", async c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    return c.json(await processDueSubscriptions(db, asOfDate ?? defaultAsOf()));
  });
}
