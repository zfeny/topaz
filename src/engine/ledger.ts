import { and, desc, eq, gt, gte, inArray, lte, or, sql } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, fixedAssets, journalEntries, postings, type Asset } from "../db/schema";
import { getAccount, getBaseCurrency, integer, NotFound, requireThat, validDate } from "./domain";
import { reconcileForeignFx } from "./fx-reconcile";

export type Line = Omit<typeof postings.$inferInsert, "id" | "entryId">;
export type Entry = Omit<typeof journalEntries.$inferInsert, "createdAt"> & { postings: Line[] };
export function baseLeg(baseCurrency: string, accountId: string, baseAmount: number): Line {
  return { accountId, baseAmount, origAmount: baseAmount, origCurrency: baseCurrency, fxRate: 1 };
}
export function cny(accountId: string, baseAmount: number): Line {
  return baseLeg("CNY", accountId, baseAmount);
}
export function balance(db: DB, accountId: string, date: string) {
  const row = db.select({ sum: sql<number>`coalesce(sum(${postings.baseAmount}), 0)` })
    .from(postings).innerJoin(journalEntries, eq(postings.entryId, journalEntries.id))
    .where(and(eq(postings.accountId, accountId), lte(journalEntries.entryDate, date))).get()!;
  return integer(row.sum);
}
export function origBalance(db: DB, accountId: string, date: string) {
  const row = db.select({ sum: sql<number>`coalesce(sum(${postings.origAmount}), 0)` })
    .from(postings).innerJoin(journalEntries, eq(postings.entryId, journalEntries.id))
    .where(and(eq(postings.accountId, accountId), lte(journalEntries.entryDate, date))).get()!;
  return integer(row.sum);
}

// A valuation closes the whole day. Same-day valuations themselves unwind in reverse posting order.
export function guardRevaluation(db: DB, accountId: string, entry: Pick<Entry, "entryDate" | "intentType">, editingId?: string) {
  const date = entry.entryDate;
  const later = entry.intentType !== "INVEST_REVALUE" ? gte(journalEntries.entryDate, date)
    : editingId === undefined ? gt(journalEntries.entryDate, date)
    : or(gt(journalEntries.entryDate, date), and(eq(journalEntries.entryDate, date),
        sql`journal_entries.rowid > (select rowid from journal_entries where id = ${editingId})`));
  const blocked = db.select({ id: journalEntries.id }).from(journalEntries)
    .innerJoin(postings, eq(postings.entryId, journalEntries.id)).where(and(
      eq(postings.accountId, accountId), eq(journalEntries.intentType, "INVEST_REVALUE"), later)).get();
  requireThat(!blocked, "Reverse the same-day or later investment revaluation first");
}
export function postJournalEntry(db: DB, entry: Entry) {
  return db.transaction(tx => {
    const baseCurrency = getBaseCurrency(tx);
    const { postings: lines, ...header } = entry;
    validDate(header.entryDate);
    requireThat(lines.length >= 2, "A journal entry needs at least two postings");
    if (header.spentAmountMinor != null)
      requireThat(integer(header.spentAmountMinor) > 0, "Spend must be positive");
    const sum = lines.reduce((s, p) => s + BigInt(integer(p.baseAmount)), 0n);
    requireThat(sum === 0n, "Base amounts must sum to zero");
    for (const p of lines) {
      integer(p.origAmount);
      if (["INCOME", "EXPENSE", "EXPENSE_REFUND", "TRANSFER", "ASSET_BUY"].includes(header.intentType)) {
        requireThat(p.baseAmount !== 0 && Math.sign(p.origAmount) === Math.sign(p.baseAmount),
          "Payment postings need nonzero amounts with matching signs");
      }
      requireThat(Number.isFinite(p.fxRate) && p.fxRate > 0, "Invalid locked FX rate");
      const account = getAccount(tx, p.accountId);
      requireThat(!account.isArchived && account.currency === p.origCurrency, "Archived account or currency mismatch");
      if (p.origCurrency === baseCurrency) {
        requireThat(p.fxRate === 1 && p.origAmount === p.baseAmount, `${baseCurrency} posting differs from its base amount`);
      }
      if (account.subtype === "INVESTMENT") guardRevaluation(tx, account.id, header);
    }
    const row = tx.insert(journalEntries).values(header).returning().get();
    tx.insert(postings).values(lines.map(line => ({ ...line, entryId: row.id }))).run();
    return row;
  }, { behavior: "immediate" });
}
function assetHistory(db: DB, asset: Asset) {
  return db.selectDistinct({ id: journalEntries.id, date: journalEntries.entryDate, type: journalEntries.intentType })
    .from(journalEntries).innerJoin(postings, eq(journalEntries.id, postings.entryId))
    .where(inArray(postings.accountId, [asset.origAccountId, asset.deprAccountId]))
    .orderBy(desc(journalEntries.entryDate)).all();
}
function undoAssetEntry(db: DB, asset: Asset, id: string, reverseDisposal: boolean) {
  const history = assetHistory(db, asset);
  const current = history.find(e => e.id === id)!;
  const accountIds = [asset.origAccountId, asset.deprAccountId];
  const assetRow = eq(fixedAssets.id, asset.id);
  if (asset.status === "DISPOSED") {
    requireThat(current.type === "ASSET_DISPOSE" && reverseDisposal, "Explicitly reverse the disposal first");
    const previous = asset.preDisposalMonth;
    const settled = history.filter(e => e.type === "DEPRECIATION" && (!previous || e.date.slice(0, 7) > previous));
    if (settled.length) db.delete(journalEntries).where(inArray(journalEntries.id, settled.map(e => e.id))).run();
    requireThat(asset.preDisposalStatus, "Disposal reversal state missing");
    db.update(fixedAssets).set({ status: asset.preDisposalStatus, disposedDate: null, disposedProceedsMinor: null,
      lastDeprMonth: previous, preDisposalMonth: null, preDisposalStatus: null }).where(assetRow).run();
    db.update(accounts).set({ isArchived: false }).where(inArray(accounts.id, accountIds)).run();
  } else if (current.type === "DEPRECIATION") {
    requireThat(current.date.slice(0, 7) === asset.lastDeprMonth, "Reverse newer depreciation periods first");
    const prior = history.find(e => e.id !== id && (e.type === "DEPRECIATION" || e.type === "OPENING"));
    db.update(fixedAssets).set({ lastDeprMonth: prior ? prior.date.slice(0, 7) : null }).where(assetRow).run();
  } else if (current.type === "ASSET_REVALUE") {
    const newerReval = history.some(
      e => e.id !== id && e.type === "ASSET_REVALUE" && e.date > current.date,
    );
    requireThat(!newerReval, "Reverse newer asset market calibrations first");
  } else {
    requireThat(history.length === 1, "Reverse dependent asset entries first");
    db.delete(fixedAssets).where(assetRow).run();
    return accountIds;
  }
  return [];
}
export function deleteJournalEntry(
  db: DB,
  id: string,
  reverseDisposal = false,
  options: { skipFxReconcile?: boolean } = {},
) {
  return db.transaction(tx => {
    const entry = tx.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
    if (!entry) throw new NotFound(`Entry ${id} does not exist`);
    const lines = tx.select({ id: postings.accountId, subtype: accounts.subtype, currency: accounts.currency }).from(postings)
      .innerJoin(accounts, eq(postings.accountId, accounts.id)).where(eq(postings.entryId, id)).all();
    for (const line of lines) {
      if (line.subtype === "INVESTMENT") guardRevaluation(tx, line.id, entry, id);
    }
    const baseCurrency = getBaseCurrency(tx);
    const ids = lines.map(l => l.id);
    const foreignIds = lines.filter(l => l.currency !== baseCurrency).map(l => l.id);
    const assets = tx.select().from(fixedAssets).where(or(inArray(fixedAssets.origAccountId, ids),
      inArray(fixedAssets.deprAccountId, ids))).all();
    const obsoleteAccounts = assets.flatMap(asset => undoAssetEntry(tx, asset, id, reverseDisposal));
    tx.delete(journalEntries).where(eq(journalEntries.id, id)).run();
    if (obsoleteAccounts.length) tx.delete(accounts).where(inArray(accounts.id, obsoleteAccounts)).run();
    if (!options.skipFxReconcile && foreignIds.length > 0) reconcileForeignFx(tx, foreignIds);
    return entry;
  }, { behavior: "immediate" });
}
export function replaceJournalEntry<T>(db: DB, id: string, compile: (tx: DB, previous: typeof journalEntries.$inferSelect) => T, reverseDisposal = false) {
  return db.transaction(tx => {
    const baseCurrency = getBaseCurrency(tx);
    const prevForeignIds = tx
      .select({ id: postings.accountId })
      .from(postings)
      .innerJoin(accounts, eq(postings.accountId, accounts.id))
      .where(and(eq(postings.entryId, id), sql`${accounts.currency} != ${baseCurrency}`))
      .all()
      .map(r => r.id);
    const previous = deleteJournalEntry(tx, id, reverseDisposal, { skipFxReconcile: true });
    const result = compile(tx, previous);
    if (prevForeignIds.length > 0) reconcileForeignFx(tx, prevForeignIds);
    return result;
  }, { behavior: "immediate" });
}
