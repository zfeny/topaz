import { eq, ne } from "drizzle-orm";
import type { DB } from "../db";
import { fixedAssets, type Asset } from "../db/schema";
import { exact, getAsset, getBaseCurrency, integer, ledgerDate, monthEnd, monthNumber, monthText, requireThat, validDate } from "./domain";
import { baseLeg, postJournalEntry, type Entry } from "./ledger";

export type Terms = Pick<Asset, "purchaseDate" | "purchasePriceMinor" | "salvageValueMinor" | "usefulLifeMonths" | "deprMethod">;
export function checkTerms(asset: Terms) {
  validDate(asset.purchaseDate);
  requireThat(integer(asset.purchasePriceMinor) > 0 && integer(asset.salvageValueMinor) >= 0 &&
    asset.salvageValueMinor <= asset.purchasePriceMinor, "Invalid price or salvage value");
  requireThat(integer(asset.usefulLifeMonths) > 0 &&
    monthNumber(asset.purchaseDate.slice(0, 7)) + asset.usefulLifeMonths <= 120000, "Invalid depreciation horizon");
}
function regularCharge(asset: Terms, k: number) {
  if (asset.deprMethod === "MARKET_VALUED") return 0n;
  const basis = BigInt(asset.purchasePriceMinor - asset.salvageValueMinor);
  const n = BigInt(asset.usefulLifeMonths);
  if (asset.deprMethod === "STRAIGHT_LINE") return basis / n;
  return basis * 2n * (n - BigInt(k) + 1n) / (n * (n + 1n));
}
export function accumulatedThrough(asset: Terms, periods: number) {
  if (asset.deprMethod === "MARKET_VALUED") return 0;
  if (periods <= 0) return 0;
  if (periods >= asset.usefulLifeMonths) return asset.purchasePriceMinor - asset.salvageValueMinor;
  if (asset.deprMethod === "STRAIGHT_LINE") return exact(BigInt(periods) * regularCharge(asset, 1));
  let total = 0n;
  for (let k = 1; k <= periods; k++) total += regularCharge(asset, k);
  return exact(total);
}
export function monthlyCharge(asset: Terms, k: number) {
  if (asset.deprMethod === "MARKET_VALUED") return 0;
  requireThat(Number.isInteger(k) && k >= 1 && k <= asset.usefulLifeMonths, "Period outside asset life");
  if (k === asset.usefulLifeMonths) {
    return asset.purchasePriceMinor - asset.salvageValueMinor - accumulatedThrough(asset, k - 1);
  }
  return exact(regularCharge(asset, k));
}
// Each depreciation period posts on the 1st of its month (or the purchase date for the acquisition month).
function* charges(asset: Asset, endDate: string, baseCurrency: string): Generator<Entry> {
  if (asset.deprMethod === "MARKET_VALUED") return;
  const first = monthNumber(asset.purchaseDate.slice(0, 7));
  const start = asset.lastDeprMonth ? monthNumber(asset.lastDeprMonth) + 1 : first;
  const end = Math.min(monthNumber(endDate.slice(0, 7)), first + asset.usefulLifeMonths - 1);
  for (let m = start; m <= end; m++) {
    const month = monthText(m);
    const date = m === first ? asset.purchaseDate : `${month}-01`;
    if (date > endDate) break;
    const amount = monthlyCharge(asset, m - first + 1);
    yield { entryDate: date, description: asset.name + " depreciation",
      intentType: "DEPRECIATION", cashflowType: "NON_CASH", sourceIntentJson: JSON.stringify({ assetId: asset.id, month }),
      postings: [baseLeg(baseCurrency, "depreciation-exp", amount), baseLeg(baseCurrency, asset.deprAccountId, -amount)] };
  }
}

// Only use a schedule read under the same write transaction as its charges.
function applyCharges(db: DB, asset: Asset, endDate: string) {
  const baseCurrency = getBaseCurrency(db);
  let count = 0;
  let lastDeprMonth = asset.lastDeprMonth;
  for (const entry of charges(asset, endDate, baseCurrency)) {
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
  const today = ledgerDate();
  const currentMonth = today.slice(0, 7);
  requireThat(yearMonth <= currentMonth, "Cannot post depreciation for a future month");
  const end = yearMonth === currentMonth ? today : monthEnd(yearMonth);
  const assets = db.select().from(fixedAssets).where(ne(fixedAssets.status, "DISPOSED")).all();
  return { assets, end };
}
export function previewMonthlyDepreciation(db: DB, yearMonth: string) {
  const baseCurrency = getBaseCurrency(db);
  const { assets, end } = monthlySchedule(db, yearMonth);
  return assets.flatMap(asset => [...charges(asset, end, baseCurrency)]);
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
// Month-start posting keeps ledger book value and asset valuation strictly identical.
export function previewAssetValuation(asset: Asset, postingsSum: number, asOfDate: string) {
  validDate(asOfDate);
  requireThat(asOfDate >= asset.purchaseDate, "Valuation precedes purchase");
  if (asset.disposedDate && asOfDate >= asset.disposedDate) {
    return { currentNetValue: 0, accumulatedDepreciation: 0, dailyCost: 0, monthToDateCharge: 0 };
  }
  const netAdjustment = integer(postingsSum);
  const accumulatedDepreciation = Math.max(0, -netAdjustment);
  const currentNetValue = integer(asset.purchasePriceMinor + netAdjustment);
  if (asset.deprMethod === "MARKET_VALUED") {
    return { currentNetValue, accumulatedDepreciation, dailyCost: 0, monthToDateCharge: 0 };
  }
  const month = asOfDate.slice(0, 7);
  const k = monthNumber(month) - monthNumber(asset.purchaseDate.slice(0, 7)) + 1;
  const firstDay = k === 1 ? Number(asset.purchaseDate.slice(8)) : 1;
  const days = BigInt(Number(monthEnd(month).slice(8)) - firstDay + 1);
  const charge = k >= 1 && k <= asset.usefulLifeMonths ? monthlyCharge(asset, k) : 0;
  const dailyCost = charge > 0 ? exact((BigInt(charge) + days / 2n) / days) : 0;
  const postedThroughMonth = asset.lastDeprMonth !== null && asset.lastDeprMonth >= month;
  const monthToDateCharge = postedThroughMonth ? 0 : charge;
  return { currentNetValue, accumulatedDepreciation, dailyCost, monthToDateCharge };
}
