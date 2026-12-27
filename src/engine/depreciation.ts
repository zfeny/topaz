import { eq, ne } from "drizzle-orm";
import type { DB } from "../db";
import { fixedAssets, type Asset } from "../db/schema";
import { exact, getAsset, integer, ledgerDate, monthEnd, monthNumber, monthText, requireThat, validDate } from "./domain";
import { cny, postJournalEntry, type Entry } from "./ledger";

export type Terms = Pick<Asset, "purchaseDate" | "purchasePriceMinor" | "salvageValueMinor" | "usefulLifeMonths" | "deprMethod">;
export function checkTerms(asset: Terms) {
  validDate(asset.purchaseDate);
  requireThat(integer(asset.purchasePriceMinor) > 0 && integer(asset.salvageValueMinor) >= 0 &&
    asset.salvageValueMinor <= asset.purchasePriceMinor, "Invalid price or salvage value");
  requireThat(integer(asset.usefulLifeMonths) > 0 &&
    monthNumber(asset.purchaseDate.slice(0, 7)) + asset.usefulLifeMonths <= 120000, "Invalid depreciation horizon");
}
function regularCharge(asset: Terms, k: number) {
  const basis = BigInt(asset.purchasePriceMinor - asset.salvageValueMinor);
  const n = BigInt(asset.usefulLifeMonths);
  if (asset.deprMethod === "STRAIGHT_LINE") return basis / n;
  return basis * 2n * (n - BigInt(k) + 1n) / (n * (n + 1n));
}
export function accumulatedThrough(asset: Terms, periods: number) {
  if (periods <= 0) return 0;
  if (periods >= asset.usefulLifeMonths) return asset.purchasePriceMinor - asset.salvageValueMinor;
  if (asset.deprMethod === "STRAIGHT_LINE") return exact(BigInt(periods) * regularCharge(asset, 1));
  let total = 0n;
  for (let k = 1; k <= periods; k++) total += regularCharge(asset, k);
  return exact(total);
}
export function monthlyCharge(asset: Terms, k: number) {
  requireThat(Number.isInteger(k) && k >= 1 && k <= asset.usefulLifeMonths, "Period outside asset life");
  if (k === asset.usefulLifeMonths) {
    return asset.purchasePriceMinor - asset.salvageValueMinor - accumulatedThrough(asset, k - 1);
  }
  return exact(regularCharge(asset, k));
}
// A mid-month disposal dates its final charge on the disposal date.
function* charges(asset: Asset, endDate: string): Generator<Entry> {
  const first = monthNumber(asset.purchaseDate.slice(0, 7));
  const start = asset.lastDeprMonth ? monthNumber(asset.lastDeprMonth) + 1 : first;
  const end = Math.min(monthNumber(endDate.slice(0, 7)), first + asset.usefulLifeMonths - 1);
  for (let m = start; m <= end; m++) {
    const month = monthText(m);
    const amount = monthlyCharge(asset, m - first + 1);
    const date = monthEnd(month);
    yield { entryDate: date > endDate ? endDate : date, description: asset.name + " depreciation",
      intentType: "DEPRECIATION", cashflowType: "NON_CASH", sourceIntentJson: JSON.stringify({ assetId: asset.id, month }),
      postings: [cny("depreciation-exp", amount), cny(asset.deprAccountId, -amount)] };
  }
}

// Only use a schedule read under the same write transaction as its charges.
function applyCharges(db: DB, asset: Asset, endDate: string) {
  let count = 0;
  let lastDeprMonth = asset.lastDeprMonth;
  for (const entry of charges(asset, endDate)) {
    postJournalEntry(db, entry);
    lastDeprMonth = entry.entryDate.slice(0, 7);
    count++;
  }
  if (count) db.update(fixedAssets).set({ lastDeprMonth }).where(eq(fixedAssets.id, asset.id)).run();
  return count;
}
export function settleAsset(db: DB, asset: Asset, endDate: string) {
  return db.transaction(tx => {
    const current = getAsset(tx, asset.id);
    requireThat(current.status !== "DISPOSED" && validDate(endDate) >= current.purchaseDate, "Invalid asset settlement");
    return applyCharges(tx, current, endDate);
  }, { behavior: "immediate" });
}
function monthlySchedule(db: DB, yearMonth: string) {
  const end = monthEnd(yearMonth);
  const today = ledgerDate();
  requireThat(yearMonth <= today.slice(0, 7), "Cannot post depreciation for a future month");
  requireThat(end <= today, "Cannot post depreciation before month end");
  const assets = db.select().from(fixedAssets).where(ne(fixedAssets.status, "DISPOSED")).all();
  return { assets, end };
}
export function previewMonthlyDepreciation(db: DB, yearMonth: string) {
  const { assets, end } = monthlySchedule(db, yearMonth);
  return assets.flatMap(asset => [...charges(asset, end)]);
}
export function runMonthlyDepreciation(db: DB, yearMonth: string) {
  return db.transaction(tx => {
    const { assets, end } = monthlySchedule(tx, yearMonth);
    return assets.reduce((count, asset) => count + applyCharges(tx, asset, end), 0);
  }, { behavior: "immediate" });
}
export function processDepreciation(db: DB, yearMonth: string, dryRun = false) {
  return dryRun
    ? { dryRun: true, entriesPosted: 0, entries: previewMonthlyDepreciation(db, yearMonth) }
    : { entriesPosted: runMonthlyDepreciation(db, yearMonth) };
}
// postingsSum is the signed balance of the contra-asset account through asOfDate.
export function previewAssetValuation(asset: Asset, postingsSum: number, asOfDate: string) {
  validDate(asOfDate);
  requireThat(asOfDate >= asset.purchaseDate, "Valuation precedes purchase");
  if (asset.disposedDate && asOfDate >= asset.disposedDate) {
    return { currentNetValue: 0, accumulatedDepreciation: 0, dailyCost: 0, monthToDateCharge: 0 };
  }
  const month = asOfDate.slice(0, 7);
  const k = monthNumber(month) - monthNumber(asset.purchaseDate.slice(0, 7)) + 1;
  const firstDay = k === 1 ? Number(asset.purchaseDate.slice(8)) : 1;
  const days = BigInt(Number(monthEnd(month).slice(8)) - firstDay + 1);
  const elapsed = BigInt(Number(asOfDate.slice(8)) - firstDay + 1);
  const charge = BigInt(k > asset.usefulLifeMonths ? 0 : monthlyCharge(asset, k));
  const today = charge * elapsed / days;
  const dailyCost = exact(today - charge * (elapsed - 1n) / days);
  const accumulatedDepreciation = Math.max(-integer(postingsSum), accumulatedThrough(asset, k - 1) + exact(today));
  return { currentNetValue: asset.purchasePriceMinor - accumulatedDepreciation, accumulatedDepreciation, dailyCost, monthToDateCharge: exact(today) };
}
