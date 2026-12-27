import { getAccrualReport, getBalanceSheet, getCashflowReport } from "./engine/reports";
import { and, between, desc, eq, getTableColumns, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { DB } from "./db";
import { accounts, journalEntries, fixedAssets, postings, exchangeRates } from "./db/schema";
import { previewAssetValuation } from "./engine/depreciation";
import { exact, getAccount, integer, monthEnd, requireThat } from "./engine/domain";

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

type EntryFilters = { accountId?: string; fromDate?: string; toDate?: string; limit?: number; offset?: number };
const entryOrder = [desc(journalEntries.entryDate), desc(journalEntries.createdAt), journalEntries.id];

export function listEntries(db: DB, opts: EntryFilters & { accountId: string }): AccountEntry[];
export function listEntries(db: DB, opts?: EntryFilters): EntryWithPostings[];
export function listEntries(db: DB, opts: EntryFilters = {}) {
  const { accountId, fromDate, toDate, limit, offset } = opts;
  requireThat(!fromDate || !toDate || fromDate <= toDate, "fromDate must not follow toDate");
  if (accountId !== undefined) getAccount(db, accountId);
  let filter = and(
    fromDate ? gte(journalEntries.entryDate, fromDate) : undefined,
    toDate ? lte(journalEntries.entryDate, toDate) : undefined,
    accountId === undefined ? undefined : inArray(journalEntries.id,
      db.select({ id: postings.entryId }).from(postings).where(eq(postings.accountId, accountId))),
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

export function exportLedger(db: DB) {
  return db.transaction(tx => ({
    exportedAt: new Date().toISOString(), baseCurrency: "CNY",
    accounts: tx.select().from(accounts).all(), entries: tx.select().from(journalEntries).all(),
    postings: tx.select().from(postings).all(), assets: tx.select().from(fixedAssets).all(),
    fxRates: tx.select().from(exchangeRates).all(),
  }));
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
      entries: entriesWithPostings(tx, between(journalEntries.entryDate, from, to)), assets: listAssets(tx, asOfDate) };
  });
}
