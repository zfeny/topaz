import { getAccrualReport, getBalanceSheet, getCashflowReport } from "./engine/reports";
import { and, between, desc, eq, getTableColumns, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "./db";
import { accounts, appSettings, journalEntries, fixedAssets, postings, exchangeRates, savingsGoals, savingsGoalEvents, subscriptions } from "./db/schema";
import { previewAssetValuation } from "./engine/depreciation";
import { exact, getAccount, getBaseCurrency, integer, monthEnd, requireThat } from "./engine/domain";
import { getFirePlan, writeFirePlanRaw, type FirePlanConfig } from "./engine/fire";
import { fxProviders, getFxConfig, isValidCustomFxUrl, type FxProvider } from "./engine/fx";
import { getSubscriptionSummary } from "./engine/subscriptions";
import { isValidCurrency } from "./shared/money";

export type UserSettings = {
  baseCurrency: string;
  baseCurrencyLocked: boolean;
  monthlyBudgetMinor: number;
  defaultPaymentAccountId: string;
  defaultDepreciationMethod: "STRAIGHT_LINE" | "SYD";
  fxProvider: FxProvider;
  fxCustomUrl: string;
};

function readSetting(db: DB, key: string): string | undefined {
  return db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).get()?.value;
}

function writeSetting(db: DB, key: string, value: string) {
  db.insert(appSettings).values({ key, value }).onConflictDoUpdate({
    target: appSettings.key,
    set: { value },
  }).run();
}

export function getUserSettings(db: DB): UserSettings {
  const baseCurrency = getBaseCurrency(db);
  const baseCurrencyLocked = Boolean(
    db.select({ id: journalEntries.id }).from(journalEntries).limit(1).get(),
  );
  const rawBudget = Number(readSetting(db, "monthly_budget_minor") ?? 0);
  const monthlyBudgetMinor = Number.isSafeInteger(rawBudget) && rawBudget > 0 ? rawBudget : 0;
  const defaultPaymentAccountId = readSetting(db, "default_payment_account_id") ?? "";
  const rawMethod = readSetting(db, "default_depreciation_method");
  const defaultDepreciationMethod = rawMethod === "SYD" ? "SYD" : "STRAIGHT_LINE";
  const fx = getFxConfig(db);
  return {
    baseCurrency,
    baseCurrencyLocked,
    monthlyBudgetMinor,
    defaultPaymentAccountId,
    defaultDepreciationMethod,
    fxProvider: fx.provider,
    fxCustomUrl: fx.customUrl,
  };
}

export function updateUserSettings(db: DB, patch: Partial<Omit<UserSettings, "baseCurrencyLocked">>): UserSettings {
  return db.transaction(tx => {
    if (patch.baseCurrency !== undefined) {
      const next = patch.baseCurrency.trim().toUpperCase();
      requireThat(isValidCurrency(next), "Invalid ISO-4217 currency code");
      const current = getBaseCurrency(tx);
      if (next !== current) {
        const hasEntries = Boolean(tx.select({ id: journalEntries.id }).from(journalEntries).limit(1).get());
        requireThat(!hasEntries, "Base currency is locked once ledger entries exist");
        writeSetting(tx, "base_currency", next);
        // Re-align system, category, and untouched base-currency accounts on an empty ledger.
        tx.update(accounts).set({ currency: next }).where(eq(accounts.currency, current)).run();
        tx.delete(exchangeRates).where(eq(exchangeRates.toCurrency, current)).run();
      } else {
        writeSetting(tx, "base_currency", next);
      }
    }
    if (patch.monthlyBudgetMinor !== undefined) {
      requireThat(Number.isSafeInteger(patch.monthlyBudgetMinor) && patch.monthlyBudgetMinor >= 0, "Invalid monthly budget");
      writeSetting(tx, "monthly_budget_minor", String(patch.monthlyBudgetMinor));
    }
    if (patch.defaultPaymentAccountId !== undefined) {
      if (patch.defaultPaymentAccountId) getAccount(tx, patch.defaultPaymentAccountId);
      writeSetting(tx, "default_payment_account_id", patch.defaultPaymentAccountId);
    }
    if (patch.defaultDepreciationMethod !== undefined) {
      requireThat(
        patch.defaultDepreciationMethod === "STRAIGHT_LINE" || patch.defaultDepreciationMethod === "SYD",
        "Invalid depreciation method",
      );
      writeSetting(tx, "default_depreciation_method", patch.defaultDepreciationMethod);
    }
    if (patch.fxProvider !== undefined) {
      requireThat(
        (fxProviders as readonly string[]).includes(patch.fxProvider),
        "Invalid FX provider",
      );
      writeSetting(tx, "fx_provider", patch.fxProvider);
    }
    if (patch.fxCustomUrl !== undefined) {
      const cleaned = patch.fxCustomUrl.trim();
      if (cleaned !== "") {
        requireThat(isValidCustomFxUrl(cleaned), "Custom FX URL must use https:// (or localhost http://)");
      }
      writeSetting(tx, "fx_custom_url", cleaned);
    }
    const result = getUserSettings(tx);
    if (result.fxProvider === "CUSTOM") {
      requireThat(
        result.fxCustomUrl.trim() !== "" && isValidCustomFxUrl(result.fxCustomUrl.trim()),
        "Provide a valid https:// custom FX URL",
      );
    }
    return result;
  }, { behavior: "immediate" });
}

export function getSyncMetadata(db: DB): { revision: number; updatedAt: string; deviceId: string } {
  const rawRev = Number(readSetting(db, "sync_revision") ?? 0);
  const revision = Number.isSafeInteger(rawRev) && rawRev >= 0 ? rawRev : 0;
  const updatedAt = readSetting(db, "sync_updated_at") ?? "";
  const deviceId = readSetting(db, "sync_device_id") ?? "server";
  return { revision, updatedAt, deviceId };
}

export function setSyncMetadata(tx: DB, meta: { revision: number; updatedAt: string; deviceId: string }) {
  writeSetting(tx, "sync_revision", String(Math.max(1, Math.trunc(meta.revision))));
  writeSetting(tx, "sync_updated_at", meta.updatedAt);
  writeSetting(tx, "sync_device_id", meta.deviceId);
}

export function getSessionEpoch(db: DB): string {
  return readSetting(db, "auth_session_epoch") ?? "1";
}

export function bumpSessionEpoch(db: DB): string {
  return db.transaction(tx => {
    const cur = Number(readSetting(tx, "auth_session_epoch") ?? "1");
    const next = String(Number.isSafeInteger(cur) && cur >= 1 ? cur + 1 : 2);
    writeSetting(tx, "auth_session_epoch", next);
    return next;
  }, { behavior: "immediate" });
}

export function listAccounts(db: DB) {
  return db.select({
    ...getTableColumns(accounts),
    origBalanceMinor: sql<number>`coalesce(sum(${postings.origAmount}), 0)`.mapWith(integer),
    baseBalanceMinor: sql<number>`coalesce(sum(${postings.baseAmount}), 0)`.mapWith(integer),
  }).from(accounts).leftJoin(postings, eq(postings.accountId, accounts.id))
    .groupBy(accounts.id).orderBy(accounts.name, accounts.id).all();
}

type JournalEntry = typeof journalEntries.$inferSelect;
type EntryWithPostings = JournalEntry & { postings: (typeof postings.$inferSelect)[] };
export type AccountEntry = EntryWithPostings & {
  accountOrigAmount: number;
  accountBaseAmount: number;
};

type EntryFilters = { accountId?: string; fromDate?: string; toDate?: string; q?: string; limit?: number; offset?: number };
const entryOrder = [desc(journalEntries.entryDate), desc(journalEntries.createdAt), journalEntries.id];

function escapeLike(raw: string): string {
  return raw.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export function listEntries(db: DB, opts: EntryFilters & { accountId: string }): AccountEntry[];
export function listEntries(db: DB, opts?: EntryFilters): EntryWithPostings[];
export function listEntries(db: DB, opts: EntryFilters = {}) {
  const { accountId, fromDate, toDate, q, limit, offset } = opts;
  requireThat(!fromDate || !toDate || fromDate <= toDate, "fromDate must not follow toDate");
  if (accountId !== undefined) getAccount(db, accountId);
  const queryText = q?.trim().toLowerCase();
  const likePattern = queryText ? `%${escapeLike(queryText)}%` : undefined;
  let filter = and(
    fromDate ? gte(journalEntries.entryDate, fromDate) : undefined,
    toDate ? lte(journalEntries.entryDate, toDate) : undefined,
    accountId === undefined ? undefined : inArray(journalEntries.id,
      db.select({ id: postings.entryId }).from(postings).where(eq(postings.accountId, accountId))),
    likePattern === undefined ? undefined : or(
      sql`lower(${journalEntries.description}) like ${likePattern} escape '\\'`,
      sql`lower(${journalEntries.entryDate}) like ${likePattern} escape '\\'`,
      sql`lower(coalesce(${journalEntries.spentCurrency}, '')) like ${likePattern} escape '\\'`,
      inArray(
        journalEntries.id,
        db.select({ id: postings.entryId })
          .from(postings)
          .innerJoin(accounts, eq(accounts.id, postings.accountId))
          .where(sql`lower(${accounts.name}) like ${likePattern} escape '\\'`),
      ),
    ),
  );
  // Page journal IDs before joining all legs. SQLite requires a LIMIT with OFFSET.
  if (limit !== undefined || offset !== undefined) {
    const page = db.select({ id: journalEntries.id }).from(journalEntries).where(filter)
      .orderBy(...entryOrder).limit(limit ?? Number.MAX_SAFE_INTEGER).offset(offset ?? 0);
    filter = inArray(journalEntries.id, page);
  }
  const entries = entriesWithPostings(db, filter);
  if (accountId === undefined) return entries;
  return entries.map(entry => {
    const legs = entry.postings.filter(p => p.accountId === accountId);
    return { ...entry,
      accountOrigAmount: exact(legs.reduce((sum, p) => sum + BigInt(p.origAmount), 0n)),
      accountBaseAmount: exact(legs.reduce((sum, p) => sum + BigInt(p.baseAmount), 0n)),
    };
  });
}

export function listAssets(db: DB, asOfDate?: string) {
  return db.transaction((tx) => {
    const assets = tx.select().from(fixedAssets).all();
    if (!asOfDate) return assets;
    const sums = tx.select({ accountId: postings.accountId, amount: sql<number>`sum(${postings.baseAmount})` })
      .from(postings).innerJoin(accounts, eq(accounts.id, postings.accountId))
      .innerJoin(journalEntries, eq(journalEntries.id, postings.entryId))
      .where(and(inArray(accounts.subtype, ["FIXED_ORIG", "FIXED_DEPR"]), lte(journalEntries.entryDate, asOfDate)))
      .groupBy(postings.accountId).all();
    const balances = new Map(sums.map(row => [row.accountId, integer(row.amount)]));
    return assets.flatMap(asset => {
      const cost = balances.get(asset.origAccountId);
      if (cost === undefined) return []; // Acquisition or historical opening was after the valuation date.
      const contra = balances.has(asset.deprAccountId) ? balances.get(asset.deprAccountId)! : 0;
      return [{ ...asset, bookValueMinor: integer(cost + contra), valuation: previewAssetValuation(asset, contra, asOfDate) }];
    });
  });
}

function entriesWithPostings(db: DB, filter?: SQL) {
  const entries = new Map<string, EntryWithPostings>();
  const rows = db.select({ entry: journalEntries, line: postings }).from(journalEntries)
    .innerJoin(postings, eq(postings.entryId, journalEntries.id))
    .where(filter).orderBy(...entryOrder, postings.id).all();
  for (const { entry, line } of rows) {
    const existing = entries.get(entry.id);
    if (existing) existing.postings.push(line);
    else entries.set(entry.id, { ...entry, postings: [line] });
  }
  return [...entries.values()];
}

export function exportLedgerInTx(tx: DB) {
  const settings = getUserSettings(tx);
  const { baseCurrencyLocked: _locked, ...exportableSettings } = settings;
  return {
    exportedAt: new Date().toISOString(),
    baseCurrency: settings.baseCurrency,
    accounts: tx.select().from(accounts).all(),
    entries: tx.select().from(journalEntries).all(),
    postings: tx.select().from(postings).all(),
    assets: tx.select().from(fixedAssets).all(),
    fxRates: tx.select().from(exchangeRates).all(),
    settings: exportableSettings,
    firePlan: getFirePlan(tx),
    goals: tx.select().from(savingsGoals).all(),
    goalEvents: tx.select().from(savingsGoalEvents).all(),
    subscriptions: tx.select().from(subscriptions).all(),
  };
}

export function exportLedger(db: DB) {
  return db.transaction(tx => exportLedgerInTx(tx));
}

export type LedgerSnapshot = {
  baseCurrency?: string;
  accounts: (typeof accounts.$inferInsert)[];
  entries: (typeof journalEntries.$inferInsert)[];
  postings: (typeof postings.$inferInsert)[];
  assets: (typeof fixedAssets.$inferInsert)[];
  fxRates: (typeof exchangeRates.$inferInsert)[];
  settings?: Partial<UserSettings>;
  firePlan?: FirePlanConfig;
  goals?: (typeof savingsGoals.$inferInsert)[];
  goalEvents?: (typeof savingsGoalEvents.$inferInsert)[];
  subscriptions?: (typeof subscriptions.$inferInsert)[];
};

export function validateLedgerSnapshot(snapshot: LedgerSnapshot) {
  requireThat(!snapshot.baseCurrency || isValidCurrency(snapshot.baseCurrency), "Unsupported backup base currency");
  // Verify double-entry balance before modifying anything.
  const entrySums = new Map<string, bigint>();
  const entryLineCounts = new Map<string, number>();
  for (const p of snapshot.postings) {
    entrySums.set(p.entryId, (entrySums.get(p.entryId) ?? 0n) + BigInt(integer(p.baseAmount)));
    entryLineCounts.set(p.entryId, (entryLineCounts.get(p.entryId) ?? 0) + 1);
  }
  for (const e of snapshot.entries) {
    const id = e.id;
    requireThat(Boolean(id), "Backup entry missing id");
    const count = entryLineCounts.get(id!) ?? 0;
    requireThat(count >= 2, `Backup entry ${id} has fewer than two postings`);
    requireThat((entrySums.get(id!) ?? 0n) === 0n, `Backup entry ${id} is not balanced`);
  }
}

export function restoreLedgerInTx(tx: DB, snapshot: LedgerSnapshot) {
  validateLedgerSnapshot(snapshot);
  tx.delete(subscriptions).run();
  tx.delete(savingsGoalEvents).run();
  tx.delete(savingsGoals).run();
  tx.delete(postings).run();
  tx.delete(fixedAssets).run();
  tx.delete(journalEntries).run();
  tx.delete(exchangeRates).run();
  tx.update(accounts).set({ parentId: null }).run();
  tx.delete(accounts).run();

  // Insert accounts with parentId = null first so self-referential FK ordering never fails.
  const parentLinks: Array<{ id: string; parentId: string }> = [];
  for (const acc of snapshot.accounts) {
    if (acc.id && acc.parentId) parentLinks.push({ id: acc.id, parentId: acc.parentId });
    tx.insert(accounts).values({ ...acc, parentId: null }).run();
  }
  for (const link of parentLinks) {
    tx.update(accounts).set({ parentId: link.parentId }).where(eq(accounts.id, link.id)).run();
  }
  if (snapshot.entries.length > 0) {
    for (const e of snapshot.entries) {
      tx.insert(journalEntries).values(e).run();
    }
  }
  if (snapshot.postings.length > 0) {
    for (const p of snapshot.postings) {
      tx.insert(postings).values(p).run();
    }
  }
  if (snapshot.assets.length > 0) {
    for (const a of snapshot.assets) {
      tx.insert(fixedAssets).values(a).run();
    }
  }
  if (snapshot.fxRates.length > 0) {
    for (const r of snapshot.fxRates) {
      tx.insert(exchangeRates).values(r).run();
    }
  }
  if (snapshot.goals && snapshot.goals.length > 0) {
    for (const g of snapshot.goals) {
      tx.insert(savingsGoals).values(g).run();
    }
  }
  if (snapshot.goalEvents && snapshot.goalEvents.length > 0) {
    for (const ev of snapshot.goalEvents) {
      tx.insert(savingsGoalEvents).values(ev).run();
    }
  }
  if (snapshot.subscriptions && snapshot.subscriptions.length > 0) {
    for (const sub of snapshot.subscriptions) {
      tx.insert(subscriptions).values(sub).run();
    }
  }
  writeSetting(tx, "seeded_defaults", "1");
  const restoredBase = snapshot.baseCurrency ?? snapshot.settings?.baseCurrency ?? "CNY";
  if (isValidCurrency(restoredBase)) {
    writeSetting(tx, "base_currency", restoredBase);
  }
  if (snapshot.settings) {
    if (snapshot.settings.monthlyBudgetMinor !== undefined) {
      writeSetting(tx, "monthly_budget_minor", String(Math.max(0, Math.trunc(snapshot.settings.monthlyBudgetMinor))));
    }
    if (snapshot.settings.defaultPaymentAccountId !== undefined) {
      writeSetting(tx, "default_payment_account_id", snapshot.settings.defaultPaymentAccountId);
    }
    if (snapshot.settings.defaultDepreciationMethod === "STRAIGHT_LINE" || snapshot.settings.defaultDepreciationMethod === "SYD") {
      writeSetting(tx, "default_depreciation_method", snapshot.settings.defaultDepreciationMethod);
    }
    if (snapshot.settings.fxProvider && (fxProviders as readonly string[]).includes(snapshot.settings.fxProvider)) {
      writeSetting(tx, "fx_provider", snapshot.settings.fxProvider);
    }
    if (snapshot.settings.fxCustomUrl !== undefined) {
      const cleaned = snapshot.settings.fxCustomUrl.trim();
      if (cleaned === "" || isValidCustomFxUrl(cleaned)) {
        writeSetting(tx, "fx_custom_url", cleaned);
      }
    }
  }
  if (snapshot.firePlan) {
    writeFirePlanRaw(tx, snapshot.firePlan);
  } else {
    tx.delete(appSettings).where(eq(appSettings.key, "fire_plan")).run();
  }
  return {
    restored: true,
    counts: {
      accounts: snapshot.accounts.length,
      entries: snapshot.entries.length,
      postings: snapshot.postings.length,
      assets: snapshot.assets.length,
      fxRates: snapshot.fxRates.length,
      goals: snapshot.goals?.length ?? 0,
      goalEvents: snapshot.goalEvents?.length ?? 0,
      subscriptions: snapshot.subscriptions?.length ?? 0,
    },
  };
}

export function restoreLedger(db: DB, snapshot: LedgerSnapshot) {
  validateLedgerSnapshot(snapshot);
  return db.transaction(tx => restoreLedgerInTx(tx, snapshot), { behavior: "immediate" });
}

export function bootstrap(db: DB, month: string, asOfDate: string) {
  const from = month + "-01", to = monthEnd(month);
  return db.transaction(tx => {
    const asOfRows = tx
      .select({
        accountId: postings.accountId,
        orig: sql<number>`coalesce(sum(${postings.origAmount}), 0)`,
        base: sql<number>`coalesce(sum(${postings.baseAmount}), 0)`,
      })
      .from(postings)
      .innerJoin(journalEntries, eq(journalEntries.id, postings.entryId))
      .innerJoin(accounts, eq(accounts.id, postings.accountId))
      .where(and(lte(journalEntries.entryDate, asOfDate), inArray(accounts.rootType, ["ASSET", "LIABILITY"])))
      .groupBy(postings.accountId)
      .all();
    const asOfBalances: Record<string, number> = {};
    const asOfOrigBalances: Record<string, number> = {};
    for (const row of asOfRows) {
      asOfBalances[row.accountId] = integer(row.base);
      asOfOrigBalances[row.accountId] = integer(row.orig);
    }
    return { accounts: listAccounts(tx), asOfBalances, asOfOrigBalances, cashflow: getCashflowReport(tx, from, to),
      accrual: getAccrualReport(tx, from, to), balanceSheet: getBalanceSheet(tx, asOfDate),
      entries: entriesWithPostings(tx, between(journalEntries.entryDate, from, to)), assets: listAssets(tx, asOfDate),
      settings: getUserSettings(tx), subscriptionSummary: getSubscriptionSummary(tx, asOfDate) };
  });
}
