import { convert } from "../shared/money";
import { and, eq, gt, inArray } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, fixedAssets, journalEntries, postings, type Account, type Asset } from "../db/schema";
import { accumulatedThrough, checkTerms, monthlyCharge, settleAsset, type Terms } from "./depreciation";
import { exact, NotFound, getAccount, getAsset, getBaseCurrency, integer, ledgerDate, monthNumber, monthText, requireThat, validDate } from "./domain";
import { balance, baseLeg, guardRevaluation, origBalance, postJournalEntry, type Entry, type Line } from "./ledger";
import { reconcileForeignFx } from "./fx-reconcile";
import { cachedRate } from "./fx";
import { liquidTypes } from "./seed";

type Meta = { entryDate: string; description: string; tags?: string[] };
type Money = { amountMinor: number; fxRate?: number };
type Spend = { actualBaseAmountMinor?: number; amountMinor?: number; fxRate?: number; spentCurrency?: string; spentAmountMinor?: number };
type AssetInput = Pick<Terms, "deprMethod" | "usefulLifeMonths" | "salvageValueMinor"> & { name: string };
export type Intent = Meta & (
  | ({ type: "EXPENSE"; paymentAccountId: string; expenseAccountId: string; excludeFromBudget?: boolean; subscriptionId?: string } & Spend)
  | ({ type: "EXPENSE_REFUND"; receiptAccountId: string; expenseAccountId: string; excludeFromBudget?: boolean } & Money)
  | ({ type: "INCOME"; receiptAccountId: string; incomeAccountId: string } & Money)
  | ({ type: "TRANSFER"; fromAccountId: string; toAccountId: string; toFxRate?: number } & Money)
  | ({ type: "ASSET_BUY"; paymentAccountId: string; asset: AssetInput } & Spend)
  | { type: "ASSET_DISPOSE"; assetId: string; receiptAccountId: string; proceedsMinor: number; fxRate?: number }
  | { type: "ASSET_REVALUE"; assetId: string; targetMarketValueMinor: number }
  | { type: "INVEST_REVALUE"; accountId: string; targetMarketValueMinor: number; fxRate?: number }
  | ({ type: "OPENING"; kind: "ACCOUNT"; accountId: string } & Money)
  | { type: "OPENING"; kind: "ASSET"; openingMonth: string; asset: AssetInput & Terms }
);
function rateFor(db: DB, currency: string, date: string, baseCurrency: string, override?: number) {
  if (currency === baseCurrency) {
    requireThat(override === undefined || override === 1, `${baseCurrency} base rate must be one`);
    return 1;
  }
  const rate = override ?? cachedRate(db, currency, date, baseCurrency);
  requireThat(rate !== undefined && Number.isFinite(rate) && rate > 0, `Missing or invalid ${currency}/${baseCurrency} rate for ${date}`);
  return rate;
}
const funds: readonly Account["subtype"][] = [...liquidTypes, "LOAN", "RECEIVABLE", "INVESTMENT"];
function role(db: DB, id: string, types: readonly Account["subtype"][]) {
  const account = getAccount(db, id);
  requireThat(!account.isArchived && types.includes(account.subtype), `Invalid or archived account for this intent: ${id}`);
  return account;
}
function moneyLine(db: DB, account: Account, date: string, amount: number, rate: number | undefined, toBase: boolean, baseCurrency: string): Line {
  const fxRate = rateFor(db, account.currency, date, baseCurrency, rate);
  const converted = convert(amount, account.currency, fxRate, toBase, 0, baseCurrency);
  return { accountId: account.id, origCurrency: account.currency, fxRate,
    origAmount: toBase ? amount : converted, baseAmount: toBase ? converted : amount };
}
function createAsset(db: DB, terms: AssetInput & Terms, lastDeprMonth: string | null, baseCurrency: string) {
  checkTerms(terms);
  const pair = (subtype: "FIXED_ORIG" | "FIXED_DEPR") => db.insert(accounts).values({
    name: subtype === "FIXED_ORIG" ? terms.name : terms.name + " accumulated depreciation",
    rootType: "ASSET", subtype, currency: baseCurrency, includeInLiquid: false,
  }).returning({ id: accounts.id }).get().id;
  return db.insert(fixedAssets).values({ ...terms, origAccountId: pair("FIXED_ORIG"),
    deprAccountId: pair("FIXED_DEPR"), lastDeprMonth }).returning().get();
}
export function postIntent(db: DB, intent: Intent, entryId?: string) {
  const date = validDate(intent.entryDate);
  return db.transaction(tx => {
    const baseCurrency = getBaseCurrency(tx);
    const base = (accountId: string, baseAmount: number) => baseLeg(baseCurrency, accountId, baseAmount);
    const foreignSpend = "paymentAccountId" in intent && intent.spentCurrency !== undefined && intent.spentCurrency !== baseCurrency;
    const post = (flow: Entry["cashflowType"], lines: Line[], asset?: Asset) => {
      const excludeFromBudget = intent.type === "EXPENSE" || intent.type === "EXPENSE_REFUND" ? Boolean(intent.excludeFromBudget) : false;
      const entry = postJournalEntry(tx, { id: entryId, entryDate: date, description: intent.description, intentType: intent.type,
        excludeFromBudget,
        ...(intent.type === "EXPENSE" && intent.subscriptionId ? { subscriptionId: intent.subscriptionId } : {}),
        ...(foreignSpend && {
          settlementStatus: intent.actualBaseAmountMinor === undefined ? "ESTIMATED" : "SETTLED",
          spentCurrency: intent.spentCurrency, spentAmountMinor: intent.spentAmountMinor,
        }),
        cashflowType: flow, sourceIntentJson: JSON.stringify(intent), tags: JSON.stringify(intent.tags ?? []), postings: lines });
      const foreignIds = lines.filter(l => l.origCurrency !== baseCurrency).map(l => l.accountId);
      if (foreignIds.length > 0) reconcileForeignFx(tx, foreignIds);
      return { entryId: entry.id, ...(asset && { assetId: asset.id }) };
    };
    const leg = (account: Account, amount: number, rate?: number, toBase = true) => moneyLine(tx, account, date, amount, rate, toBase, baseCurrency);
    const opposite = (source: Line, dest: Account, rate?: number) => {
      if (dest.currency !== source.origCurrency) return leg(dest, -source.baseAmount, rate, false);
      requireThat(rate === undefined || rate === source.fxRate, "Conflicting rates for the same currency");
      return { ...source, accountId: dest.id, origAmount: -source.origAmount, baseAmount: -source.baseAmount };
    };
    const account = (id: string, types = funds) => role(tx, id, types);
    function paymentLine(acct: Account, spend: Spend) {
      if (spend.spentCurrency === undefined && spend.spentAmountMinor === undefined) {
        requireThat(spend.amountMinor !== undefined && integer(spend.amountMinor) > 0, "Payment amount is required");
        return leg(acct, -spend.amountMinor, spend.fxRate);
      }
      requireThat(acct.currency === baseCurrency &&
        spend.spentCurrency && /^[A-Z]{3}$/.test(spend.spentCurrency) &&
        spend.spentAmountMinor !== undefined && integer(spend.spentAmountMinor) > 0, `Foreign spend requires a ${baseCurrency} payment account, currency and positive amount`);
      requireThat(spend.amountMinor === undefined && spend.fxRate === undefined, "Ambiguous card spend");
      if (spend.spentCurrency === baseCurrency) return base(acct.id, -spend.spentAmountMinor);
      if (spend.actualBaseAmountMinor !== undefined) return base(acct.id, -spend.actualBaseAmountMinor);
      const rate = rateFor(tx, spend.spentCurrency, date, baseCurrency);
      const estimate = convert(spend.spentAmountMinor, spend.spentCurrency, rate, true, acct.fxMarkupBps, baseCurrency);
      return base(acct.id, -estimate);
    }
    if ("paymentAccountId" in intent && intent.actualBaseAmountMinor !== undefined)
      requireThat(foreignSpend && integer(intent.actualBaseAmountMinor) > 0, `Actual ${baseCurrency} amount must be positive and for foreign spending`);
    if ("amountMinor" in intent && intent.amountMinor !== undefined && intent.type !== "OPENING") requireThat(integer(intent.amountMinor) > 0, "Amount must be positive");
    switch (intent.type) {
      case "EXPENSE": {
        const payment = paymentLine(account(intent.paymentAccountId), intent);
        const expense = account(intent.expenseAccountId, ["OPERATING_EXPENSE"]);
        requireThat(!foreignSpend || expense.currency === baseCurrency, `Foreign card spending requires a ${baseCurrency} expense category`);
        return post("OPERATING", [opposite(payment, expense), payment]);
      }
      case "EXPENSE_REFUND": {
        const receipt = leg(account(intent.receiptAccountId), intent.amountMinor, intent.fxRate);
        const expense = account(intent.expenseAccountId, ["OPERATING_EXPENSE"]);
        return post("OPERATING", [receipt, opposite(receipt, expense)]);
      }
      case "INCOME": {
        const receipt = leg(account(intent.receiptAccountId), intent.amountMinor, intent.fxRate);
        return post("OPERATING", [receipt, opposite(receipt, account(intent.incomeAccountId, ["OPERATING_INCOME"]))]);
      }
      case "TRANSFER": {
        requireThat(intent.fromAccountId !== intent.toAccountId, "Transfer needs distinct accounts");
        const from = account(intent.fromAccountId), to = account(intent.toAccountId);
        const source = leg(from, -intent.amountMinor, intent.fxRate);
        const flow = [from.subtype, to.subtype].includes("INVESTMENT") ? "INVEST_FLOW" : "NON_CASH";
        return post(flow, [source, opposite(source, to, intent.toFxRate)]);
      }
      case "ASSET_BUY": {
        const payment = paymentLine(account(intent.paymentAccountId, [...liquidTypes, "LOAN"]), intent);
        const asset = createAsset(tx, { ...intent.asset, purchaseDate: date, purchasePriceMinor: -payment.baseAmount }, null, baseCurrency);
        return post("CAPEX", [base(asset.origAccountId, asset.purchasePriceMinor), payment], asset);
      }
      case "ASSET_DISPOSE": {
        const asset = getAsset(tx, intent.assetId);
        requireThat(asset.status !== "DISPOSED" && date >= asset.purchaseDate, "Invalid disposal date or asset already disposed");
        const later = tx.select({ id: journalEntries.id }).from(journalEntries).innerJoin(postings, eq(postings.entryId, journalEntries.id))
          .where(and(eq(postings.accountId, asset.deprAccountId), gt(journalEntries.entryDate, date))).get();
        requireThat(!later, "Reverse later asset entries before disposal");
        requireThat(integer(intent.proceedsMinor) >= 0, "Negative disposal proceeds");
        const receipt = leg(account(intent.receiptAccountId, liquidTypes), intent.proceedsMinor, intent.fxRate);
        settleAsset(tx, asset, date);
        const cost = balance(tx, asset.origAccountId, date), depr = -balance(tx, asset.deprAccountId, date);
        const result = post("ASSET_DISPOSE_CASH", [receipt, base(asset.origAccountId, -cost),
          base(asset.deprAccountId, depr), base("disposal-pnl", cost - depr - receipt.baseAmount)], asset);
        tx.update(fixedAssets).set({ status: "DISPOSED", disposedDate: date, disposedProceedsMinor: receipt.baseAmount,
          preDisposalMonth: asset.lastDeprMonth, preDisposalStatus: asset.status }).where(eq(fixedAssets.id, asset.id)).run();
        tx.update(accounts).set({ isArchived: true }).where(inArray(accounts.id, [asset.origAccountId, asset.deprAccountId])).run();
        return result;
      }
      case "ASSET_REVALUE": {
        requireThat(integer(intent.targetMarketValueMinor) >= 0, "Negative target value");
        const asset = getAsset(tx, intent.assetId);
        requireThat(asset.status !== "DISPOSED" && date >= asset.purchaseDate, "Invalid revaluation date or asset already disposed");
        const later = tx.select({ id: journalEntries.id }).from(journalEntries)
          .innerJoin(postings, eq(postings.entryId, journalEntries.id))
          .where(and(
            eq(postings.accountId, asset.deprAccountId),
            eq(journalEntries.intentType, "ASSET_REVALUE"),
            gt(journalEntries.entryDate, date),
          )).get();
        requireThat(!later, "Reverse later asset market calibration first");
        const currentBook = integer(balance(tx, asset.origAccountId, date) + balance(tx, asset.deprAccountId, date));
        const delta = integer(intent.targetMarketValueMinor - currentBook);
        return post("NON_CASH", [base(asset.deprAccountId, delta), base("unrealized-pnl", -delta)], asset);
      }
      case "INVEST_REVALUE": {
        requireThat(integer(intent.targetMarketValueMinor) >= 0, "Negative target value");
        const inv = account(intent.accountId, ["INVESTMENT"]);
        const fxRate = rateFor(tx, inv.currency, date, baseCurrency, intent.fxRate);
        const targetBase = convert(intent.targetMarketValueMinor, inv.currency, fxRate, true, 0, baseCurrency);
        const origDelta = integer(intent.targetMarketValueMinor - origBalance(tx, inv.id, date));
        const baseDelta = integer(targetBase - balance(tx, inv.id, date));
        return post("NON_CASH", [
          { accountId: inv.id, origCurrency: inv.currency, fxRate, origAmount: origDelta, baseAmount: baseDelta },
          base("unrealized-pnl", -baseDelta),
        ]);
      }
      case "OPENING": {
        if (intent.kind === "ACCOUNT") {
          requireThat(integer(intent.amountMinor) !== 0, "Opening balance must be nonzero.");
          const acct = account(intent.accountId);
          const line = leg(acct, acct.rootType === "LIABILITY" ? -intent.amountMinor : intent.amountMinor, intent.fxRate);
          return post("NON_CASH", [line, base("opening-equity", -line.baseAmount)]);
        }
        requireThat(intent.openingMonth === date.slice(0, 7) && intent.asset.purchaseDate <= date, "Opening month/date mismatch or future purchase");
        const purchaseMonth = intent.asset.purchaseDate.slice(0, 7);
        const currentMonth = ledgerDate().slice(0, 7);
        const futureOpeningMonth = intent.openingMonth > currentMonth;
        const completedCutoff = futureOpeningMonth
          ? monthText(monthNumber(intent.openingMonth) - 1)
          : intent.openingMonth;
        const hasCompletedMonths = completedCutoff >= purchaseMonth;
        const lastDeprMonth = hasCompletedMonths ? completedCutoff : null;
        const asset = createAsset(tx, intent.asset, lastDeprMonth, baseCurrency);
        const k = hasCompletedMonths ? monthNumber(completedCutoff) - monthNumber(purchaseMonth) + 1 : 0;
        const depr = accumulatedThrough(asset, k);
        const lines: Line[] = [base(asset.origAccountId, asset.purchasePriceMinor)];
        if (depr > 0) lines.push(base(asset.deprAccountId, -depr));
        lines.push(base("opening-equity", depr - asset.purchasePriceMinor));
        return post("NON_CASH", lines, asset);
      }
    }
  }, { behavior: "immediate" });
}

// Settle the acquisition and its already-booked depreciation against the same cost basis.
export function settleEntry(db: DB, id: string, actual: number) {
  requireThat(integer(actual) > 0, "Actual base amount must be positive");
  return db.transaction(tx => {
    const baseCurrency = getBaseCurrency(tx);
    const entry = tx.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
    if (!entry) throw new NotFound("Entry does not exist");
    requireThat(entry.settlementStatus === "ESTIMATED" && entry.spentCurrency && entry.spentCurrency !== baseCurrency &&
      entry.spentAmountMinor && integer(entry.spentAmountMinor) > 0 && ["EXPENSE", "ASSET_BUY"].includes(entry.intentType),
      "Only estimated foreign purchases can be settled");
    const legs = tx.select().from(postings).where(eq(postings.entryId, id)).all();
    const debit = legs.find(p => p.baseAmount > 0);
    requireThat(legs.length === 2 && debit && legs.every(p => p.origCurrency === baseCurrency) &&
      legs[0].baseAmount === -legs[1].baseAmount, `Settlement requires two balanced ${baseCurrency} postings`);
    for (const leg of legs) {
      if (getAccount(tx, leg.accountId).subtype === "INVESTMENT") guardRevaluation(tx, leg.accountId, entry);
    }
    if (entry.intentType === "ASSET_BUY") {
      const asset = tx.select().from(fixedAssets).where(eq(fixedAssets.origAccountId, debit.accountId)).get();
      requireThat(asset && asset.status !== "DISPOSED", "Reverse the disposal before settling the purchase");
      const terms = { ...asset, purchasePriceMinor: actual };
      checkTerms(terms);
      tx.update(fixedAssets).set({ purchasePriceMinor: actual }).where(eq(fixedAssets.id, asset.id)).run();
      const charges = tx.select({ id: journalEntries.id, date: journalEntries.entryDate }).from(journalEntries)
        .innerJoin(postings, eq(postings.entryId, journalEntries.id)).where(and(
          eq(postings.accountId, asset.deprAccountId), eq(journalEntries.intentType, "DEPRECIATION"))).all();
      for (const charge of charges) {
        const pair = tx.select().from(postings).where(eq(postings.entryId, charge.id)).all();
        requireThat(pair.length === 2 && pair.some(p => p.accountId === "depreciation-exp") &&
          pair.every(p => p.origCurrency === baseCurrency && p.origAmount === p.baseAmount && p.fxRate === 1) &&
          pair[0].baseAmount === -pair[1].baseAmount, "Invalid depreciation posting pair");
        const k = monthNumber(charge.date.slice(0, 7)) - monthNumber(asset.purchaseDate.slice(0, 7)) + 1;
        const amount = monthlyCharge(terms, k);
        for (const [account, value] of [[asset.deprAccountId, -amount], ["depreciation-exp", amount]] as const)
          tx.update(postings).set({ baseAmount: value, origAmount: value }).where(and(
            eq(postings.entryId, charge.id), eq(postings.accountId, account))).run();
      }
    }
    for (const leg of legs) {
      const value = leg.baseAmount > 0 ? actual : -actual;
      tx.update(postings).set({ baseAmount: value, origAmount: value, fxRate: 1 }).where(eq(postings.id, leg.id)).run();
    }
    const sourceIntentJson = JSON.stringify({ ...JSON.parse(entry.sourceIntentJson), actualBaseAmountMinor: actual });
    return tx.update(journalEntries).set({ settlementStatus: "SETTLED", sourceIntentJson }).where(eq(journalEntries.id, id)).returning().get();
  }, { behavior: "immediate" });
}

export function setEntryBudgetExclusion(db: DB, id: string, excludeFromBudget: boolean) {
  return db.transaction(tx => {
    const entry = tx.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
    if (!entry) throw new NotFound("Entry does not exist");
    requireThat(entry.intentType === "EXPENSE" || entry.intentType === "EXPENSE_REFUND", "Only expense entries can be excluded from daily budget");
    let sourceIntentJson = entry.sourceIntentJson;
    if (sourceIntentJson) {
      try {
        const parsed = JSON.parse(sourceIntentJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          if (excludeFromBudget) parsed.excludeFromBudget = true;
          else delete parsed.excludeFromBudget;
          sourceIntentJson = JSON.stringify(parsed);
        }
      } catch {
        // Keep legacy/unparseable sourceIntentJson intact while updating the flag.
      }
    }
    return tx.update(journalEntries).set({ excludeFromBudget, sourceIntentJson }).where(eq(journalEntries.id, id)).returning().get();
  }, { behavior: "immediate" });
}
