import { eq, ne } from "drizzle-orm";
import type { DB } from "../db";
import { fixedAssets, type Asset } from "../db/schema";
import { exact, integer, monthEnd, monthNumber, monthText, requireThat, validDate } from "./domain";
import { cny, postJournalEntry } from "./ledger";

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
// Caller holds the write transaction. A mid-month disposal dates its final charge on the disposal date.
export function settleAsset(db: DB, asset: Asset, endDate: string) {
  const first = monthNumber(asset.purchaseDate.slice(0, 7));
  const start = asset.lastDeprMonth ? monthNumber(asset.lastDeprMonth) + 1 : first;
  const end = Math.min(monthNumber(endDate.slice(0, 7)), first + asset.usefulLifeMonths - 1);
  for (let m = start; m <= end; m++) {
    const month = monthText(m);
    const amount = monthlyCharge(asset, m - first + 1);
    const date = monthEnd(month);
    postJournalEntry(db, { entryDate: date > endDate ? endDate : date, description: asset.name + " depreciation",
      intentType: "DEPRECIATION", cashflowType: "NON_CASH", sourceIntentJson: JSON.stringify({ assetId: asset.id, month }),
      postings: [cny("depreciation-exp", amount), cny(asset.deprAccountId, -amount)] });
  }
  if (end < start) return 0;
  db.update(fixedAssets).set({ lastDeprMonth: monthText(end) }).where(eq(fixedAssets.id, asset.id)).run();
  return end - start + 1;
}
export function runMonthlyDepreciation(db: DB, yearMonth: string) {
  const end = monthEnd(yearMonth);
  requireThat(yearMonth <= new Date().toISOString().slice(0, 7), "Cannot post depreciation for a future month");
  return db.transaction(tx => {
    const assets = tx.select().from(fixedAssets).where(ne(fixedAssets.status, "DISPOSED")).all();
    return assets.reduce((count, asset) => count + settleAsset(tx, asset, end), 0);
  }, { behavior: "immediate" });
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
