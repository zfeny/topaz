import { getAccrualReport, getBalanceSheet, getCashflowReport } from "./engine/reports";
import { and, between, desc, eq, getTableColumns, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { DB } from "./db";
import { accounts, journalEntries, fixedAssets, postings, exchangeRates } from "./db/schema";
import { previewAssetValuation } from "./engine/depreciation";
import { getAccount, integer, monthEnd } from "./engine/domain";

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

export function listEntries(db: DB, opts: { accountId: string }): AccountEntry[];
export function listEntries(db: DB, opts?: { accountId?: string }): EntryWithPostings[];
export function listEntries(db: DB, opts: { accountId?: string } = {}) {
  const order = [desc(journalEntries.entryDate), desc(journalEntries.createdAt), journalEntries.id];
  if (opts.accountId === undefined) return entriesWithPostings(db);

  const accountId = opts.accountId;
  getAccount(db, accountId);
  const matches = db.select({
    entryId: postings.entryId,
    orig: sql<number>`sum(${postings.origAmount})`.mapWith(integer).as("account_orig"),
    base: sql<number>`sum(${postings.baseAmount})`.mapWith(integer).as("account_base"),
  }).from(postings).where(eq(postings.accountId, accountId)).groupBy(postings.entryId).as("matches");

  const rows = db.select({ entry: journalEntries, posting: postings, orig: matches.orig, base: matches.base })
    .from(matches).innerJoin(journalEntries, eq(journalEntries.id, matches.entryId))
    .innerJoin(postings, eq(postings.entryId, matches.entryId)).orderBy(...order, postings.id).all();
  const entries = new Map<string, AccountEntry>();
  for (const { entry, posting, orig, base } of rows) {
    const existing = entries.get(entry.id);
    if (existing) existing.postings.push(posting);
    else entries.set(entry.id, { ...entry, accountOrigAmount: orig, accountBaseAmount: base, postings: [posting] });
  }
  return [...entries.values()];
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
    .where(filter).orderBy(desc(journalEntries.entryDate),
      desc(journalEntries.createdAt), journalEntries.id, postings.id).all();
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
    return { accounts: listAccounts(tx), cashflow: getCashflowReport(tx, from, to),
      accrual: getAccrualReport(tx, from, to), balanceSheet: getBalanceSheet(tx, asOfDate),
      entries: entriesWithPostings(tx, between(journalEntries.entryDate, from, to)), assets: listAssets(tx, asOfDate) };
  });
}
