import { convert } from "../shared/money";
import { and, eq, gt, inArray } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, fixedAssets, journalEntries, postings, type Account, type Asset } from "../db/schema";
import { accumulatedThrough, checkTerms, monthlyCharge, settleAsset, type Terms } from "./depreciation";
import { exact, NotFound, getAccount, getAsset, integer, ledgerDate, monthEnd, monthNumber, monthText, requireThat, validDate } from "./domain";
import { balance, cny, guardRevaluation, origBalance, postJournalEntry, type Entry, type Line } from "./ledger";
import { cachedRate } from "./fx";
import { liquidTypes } from "./seed";

type Meta = { entryDate: string; description: string; tags?: string[] };
type Money = { amountMinor: number; fxRate?: number };
type Spend = { actualBaseAmountMinor?: number; amountMinor?: number; fxRate?: number; spentCurrency?: string; spentAmountMinor?: number };
type AssetInput = Pick<Terms, "deprMethod" | "usefulLifeMonths" | "salvageValueMinor"> & { name: string };
export type Intent = Meta & (
  | ({ type: "EXPENSE"; paymentAccountId: string; expenseAccountId: string; excludeFromBudget?: boolean } & Spend)
  | ({ type: "INCOME"; receiptAccountId: string; incomeAccountId: string } & Money)
  | ({ type: "TRANSFER"; fromAccountId: string; toAccountId: string; toFxRate?: number } & Money)
  | ({ type: "ASSET_BUY"; paymentAccountId: string; asset: AssetInput } & Spend)
  | { type: "ASSET_DISPOSE"; assetId: string; receiptAccountId: string; proceedsMinor: number; fxRate?: number }
  | { type: "INVEST_REVALUE"; accountId: string; targetMarketValueMinor: number; fxRate?: number }
  | ({ type: "OPENING"; kind: "ACCOUNT"; accountId: string } & Money)
  | { type: "OPENING"; kind: "ASSET"; openingMonth: string; asset: AssetInput & Terms }
);
function rateFor(db: DB, currency: string, date: string, override?: number) {
  if (currency === "CNY") {
    requireThat(override === undefined || override === 1, "CNY base rate must be one");
    return 1;
  }
  const rate = override ?? cachedRate(db, currency, date);
  requireThat(rate !== undefined && Number.isFinite(rate) && rate > 0, `Missing or invalid ${currency}/CNY rate for ${date}`);
  return rate;
}
const funds: readonly Account["subtype"][] = [...liquidTypes, "RECEIVABLE", "INVESTMENT"];
function role(db: DB, id: string, types: readonly Account["subtype"][]) {
  const account = getAccount(db, id);
  requireThat(!account.isArchived && types.includes(account.subtype), `Invalid or archived account for this intent: ${id}`);
  return account;
}
function moneyLine(db: DB, account: Account, date: string, amount: number, rate: number | undefined, toBase: boolean): Line {
  const fxRate = rateFor(db, account.currency, date, rate);
  const converted = convert(amount, account.currency, fxRate, toBase);
  return { accountId: account.id, origCurrency: account.currency, fxRate,
    origAmount: toBase ? amount : converted, baseAmount: toBase ? converted : amount };
}
function createAsset(db: DB, terms: AssetInput & Terms, lastDeprMonth: string | null) {
  checkTerms(terms);
  const pair = (subtype: "FIXED_ORIG" | "FIXED_DEPR") => db.insert(accounts).values({
    name: subtype === "FIXED_ORIG" ? terms.name : terms.name + " accumulated depreciation",
    rootType: "ASSET", subtype, currency: "CNY", includeInLiquid: false,
  }).returning({ id: accounts.id }).get().id;
  return db.insert(fixedAssets).values({ ...terms, origAccountId: pair("FIXED_ORIG"),
    deprAccountId: pair("FIXED_DEPR"), lastDeprMonth }).returning().get();
}
export function postIntent(db: DB, intent: Intent, entryId?: string) {
  const date = validDate(intent.entryDate);
  return db.transaction(tx => {
    const foreignSpend = "paymentAccountId" in intent && intent.spentCurrency !== undefined && intent.spentCurrency !== "CNY";
    const post = (flow: Entry["cashflowType"], lines: Line[], asset?: Asset) => {
      const excludeFromBudget = intent.type === "EXPENSE" ? Boolean(intent.excludeFromBudget) : false;
      const entry = postJournalEntry(tx, { id: entryId, entryDate: date, description: intent.description, intentType: intent.type,
        excludeFromBudget,
        ...(foreignSpend && {
          settlementStatus: intent.actualBaseAmountMinor === undefined ? "ESTIMATED" : "SETTLED",
          spentCurrency: intent.spentCurrency, spentAmountMinor: intent.spentAmountMinor,
        }),
        cashflowType: flow, sourceIntentJson: JSON.stringify(intent), tags: JSON.stringify(intent.tags ?? []), postings: lines });
      return { entryId: entry.id, ...(asset && { assetId: asset.id }) };
    };
    const leg = (account: Account, amount: number, rate?: number, toBase = true) => moneyLine(tx, account, date, amount, rate, toBase);
    const opposite = (source: Line, dest: Account, rate?: number) => {
      if (dest.currency !== source.origCurrency) return leg(dest, -source.baseAmount, rate, false);
      requireThat(rate === undefined || rate === source.fxRate, "Conflicting rates for the same currency");
      return { ...source, accountId: dest.id, origAmount: -source.origAmount, baseAmount: -source.baseAmount };
    };
    const account = (id: string, types = funds) => role(tx, id, types);
    function ensureFxPnlAccount() {
      tx.insert(accounts).values({
        id: "fx-pnl",
        name: "FX Gain/Loss",
        rootType: "EQUITY",
        subtype: "UNREALIZED_PNL",
        currency: "CNY",
        includeInLiquid: false,
      }).onConflictDoNothing({ target: accounts.id }).run();
    }
    // Relieve weighted-average CNY carrying cost when reducing a foreign-currency asset or liability balance,
    // booking the realized FX gain/loss so emptied wallets never leave phantom CNY residuals.
    function relieveFx(acct: Account, line: Line): { line: Line; fxPnl?: Line } {
      if (acct.currency === "CNY" || line.origAmount === 0) return { line };
      const curOrig = origBalance(tx, acct.id, date);
      const curBase = balance(tx, acct.id, date);
      if (line.origAmount < 0 && curOrig > 0 && curBase > 0) {
        const outOrig = -line.origAmount;
        const relievedOrig = Math.min(outOrig, curOrig);
        const relievedBase =
          relievedOrig === curOrig
            ? curBase
            : exact((BigInt(curBase) * BigInt(relievedOrig) + BigInt(curOrig) / 2n) / BigInt(curOrig));
        const overdraftOrig = outOrig - relievedOrig;
        const overdraftBase = overdraftOrig > 0 ? convert(overdraftOrig, acct.currency, line.fxRate, true) : 0;
        const walletBaseReduction = exact(BigInt(relievedBase) + BigInt(overdraftBase));
        if (walletBaseReduction <= 0) return { line };
        const spotBase = -line.baseAmount;
        const fxDiff = exact(BigInt(spotBase) - BigInt(walletBaseReduction));
        if (fxDiff === 0) return { line };
        ensureFxPnlAccount();
        return {
          line: { ...line, baseAmount: -walletBaseReduction },
          fxPnl: cny("fx-pnl", -fxDiff),
        };
      }
      if (line.origAmount > 0 && curOrig < 0 && curBase < 0) {
        const inOrig = line.origAmount;
        const debtOrig = -curOrig;
        const debtBase = -curBase;
        const relievedOrig = Math.min(inOrig, debtOrig);
        const relievedBase =
          relievedOrig === debtOrig
            ? debtBase
            : exact((BigInt(debtBase) * BigInt(relievedOrig) + BigInt(debtOrig) / 2n) / BigInt(debtOrig));
        const excessOrig = inOrig - relievedOrig;
        const excessBase = excessOrig > 0 ? convert(excessOrig, acct.currency, line.fxRate, true) : 0;
        const walletBaseAddition = exact(BigInt(relievedBase) + BigInt(excessBase));
        if (walletBaseAddition <= 0) return { line };
        const spotBase = line.baseAmount;
        const fxDiff = exact(BigInt(walletBaseAddition) - BigInt(spotBase));
        if (fxDiff === 0) return { line };
        ensureFxPnlAccount();
        return {
          line: { ...line, baseAmount: walletBaseAddition },
          fxPnl: cny("fx-pnl", -fxDiff),
        };
      }
      return { line };
    }
    function paymentLine(acct: Account, spend: Spend) {
      if (spend.spentCurrency === undefined && spend.spentAmountMinor === undefined) {
        requireThat(spend.amountMinor !== undefined && integer(spend.amountMinor) > 0, "Payment amount is required");
        return leg(acct, -spend.amountMinor, spend.fxRate);
      }
      requireThat(acct.currency === "CNY" &&
        spend.spentCurrency && /^[A-Z]{3}$/.test(spend.spentCurrency) &&
        spend.spentAmountMinor !== undefined && integer(spend.spentAmountMinor) > 0, "Foreign spend requires a CNY payment account, currency and positive amount");
      requireThat(spend.amountMinor === undefined && spend.fxRate === undefined, "Ambiguous card spend");
      if (spend.spentCurrency === "CNY") return cny(acct.id, -spend.spentAmountMinor);
      if (spend.actualBaseAmountMinor !== undefined) return cny(acct.id, -spend.actualBaseAmountMinor);
      const rate = rateFor(tx, spend.spentCurrency, date);
      const estimate = convert(spend.spentAmountMinor, spend.spentCurrency, rate, true, acct.fxMarkupBps);
      return cny(acct.id, -estimate);
    }
    if ("paymentAccountId" in intent && intent.actualBaseAmountMinor !== undefined)
      requireThat(foreignSpend && integer(intent.actualBaseAmountMinor) > 0, "Actual CNY amount must be positive and for foreign spending");
    if ("amountMinor" in intent && intent.amountMinor !== undefined && intent.type !== "OPENING") requireThat(integer(intent.amountMinor) > 0, "Amount must be positive");
    switch (intent.type) {
      case "EXPENSE": {
        const payAcct = account(intent.paymentAccountId);
        const rawPayment = paymentLine(payAcct, intent);
        const expense = account(intent.expenseAccountId, ["OPERATING_EXPENSE"]);
        requireThat(!foreignSpend || expense.currency === "CNY", "Foreign card spending requires a CNY expense category");
        const expLeg = opposite(rawPayment, expense);
        const { line: payment, fxPnl } = relieveFx(payAcct, rawPayment);
        return post("OPERATING", fxPnl ? [expLeg, payment, fxPnl] : [expLeg, payment]);
      }
      case "INCOME": {
        const recAcct = account(intent.receiptAccountId);
        const rawReceipt = leg(recAcct, intent.amountMinor, intent.fxRate);
        const income = account(intent.incomeAccountId, ["OPERATING_INCOME"]);
        const incLeg = opposite(rawReceipt, income);
        const { line: receipt, fxPnl } = relieveFx(recAcct, rawReceipt);
        return post("OPERATING", fxPnl ? [receipt, incLeg, fxPnl] : [receipt, incLeg]);
      }
      case "TRANSFER": {
        requireThat(intent.fromAccountId !== intent.toAccountId, "Transfer needs distinct accounts");
        const from = account(intent.fromAccountId), to = account(intent.toAccountId);
        const rawSource = leg(from, -intent.amountMinor, intent.fxRate);
        const rawDest = opposite(rawSource, to, intent.toFxRate);
        const relFrom = relieveFx(from, rawSource);
        const relTo = relieveFx(to, rawDest);
        const fxSum = (relFrom.fxPnl?.baseAmount ?? 0) + (relTo.fxPnl?.baseAmount ?? 0);
        const flow = [from.subtype, to.subtype].includes("INVESTMENT") ? "INVEST_FLOW" : "NON_CASH";
        const lines: Line[] = [relFrom.line, relTo.line];
        if (fxSum !== 0) lines.push(cny("fx-pnl", fxSum));
        return post(flow, lines);
      }
      case "ASSET_BUY": {
        const payAcct = account(intent.paymentAccountId, liquidTypes);
        const rawPayment = paymentLine(payAcct, intent);
        const asset = createAsset(tx, { ...intent.asset, purchaseDate: date, purchasePriceMinor: -rawPayment.baseAmount }, null);
        const { line: payment, fxPnl } = relieveFx(payAcct, rawPayment);
        return post("CAPEX", fxPnl ? [cny(asset.origAccountId, asset.purchasePriceMinor), payment, fxPnl] : [cny(asset.origAccountId, asset.purchasePriceMinor), payment], asset);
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
        const result = post("ASSET_DISPOSE_CASH", [receipt, cny(asset.origAccountId, -cost),
          cny(asset.deprAccountId, depr), cny("disposal-pnl", cost - depr - receipt.baseAmount)], asset);
        tx.update(fixedAssets).set({ status: "DISPOSED", disposedDate: date, disposedProceedsMinor: receipt.baseAmount,
          preDisposalMonth: asset.lastDeprMonth, preDisposalStatus: asset.status }).where(eq(fixedAssets.id, asset.id)).run();
        tx.update(accounts).set({ isArchived: true }).where(inArray(accounts.id, [asset.origAccountId, asset.deprAccountId])).run();
        return result;
      }
      case "INVEST_REVALUE": {
        requireThat(integer(intent.targetMarketValueMinor) >= 0, "Negative target value");
        const inv = account(intent.accountId, ["INVESTMENT"]);
        const fxRate = rateFor(tx, inv.currency, date, intent.fxRate);
        const targetBase = convert(intent.targetMarketValueMinor, inv.currency, fxRate, true);
        const origDelta = integer(intent.targetMarketValueMinor - origBalance(tx, inv.id, date));
        const baseDelta = integer(targetBase - balance(tx, inv.id, date));
        return post("NON_CASH", [
          { accountId: inv.id, origCurrency: inv.currency, fxRate, origAmount: origDelta, baseAmount: baseDelta },
          cny("unrealized-pnl", -baseDelta),
        ]);
      }
      case "OPENING": {
        if (intent.kind === "ACCOUNT") {
          requireThat(integer(intent.amountMinor) !== 0, "Opening balance must be nonzero.");
          const acct = account(intent.accountId);
          const line = leg(acct, acct.rootType === "LIABILITY" ? -intent.amountMinor : intent.amountMinor, intent.fxRate);
          return post("NON_CASH", [line, cny("opening-equity", -line.baseAmount)]);
        }
        requireThat(intent.openingMonth === date.slice(0, 7) && intent.asset.purchaseDate <= date, "Opening month/date mismatch or future purchase");
        const purchaseMonth = intent.asset.purchaseDate.slice(0, 7);
        const unfinishedOpeningMonth = monthEnd(intent.openingMonth) > ledgerDate();
        const completedCutoff = unfinishedOpeningMonth
          ? monthText(monthNumber(intent.openingMonth) - 1)
          : intent.openingMonth;
        const hasCompletedMonths = completedCutoff >= purchaseMonth;
        const lastDeprMonth = hasCompletedMonths ? completedCutoff : null;
        const asset = createAsset(tx, intent.asset, lastDeprMonth);
        const k = hasCompletedMonths ? monthNumber(completedCutoff) - monthNumber(purchaseMonth) + 1 : 0;
        const depr = accumulatedThrough(asset, k);
        const lines: Line[] = [cny(asset.origAccountId, asset.purchasePriceMinor)];
        if (depr > 0) lines.push(cny(asset.deprAccountId, -depr));
        lines.push(cny("opening-equity", depr - asset.purchasePriceMinor));
        return post("NON_CASH", lines, asset);
      }
    }
  }, { behavior: "immediate" });
}

// Settle the acquisition and its already-booked depreciation against the same cost basis.
export function settleEntry(db: DB, id: string, actual: number) {
  requireThat(integer(actual) > 0, "Actual CNY amount must be positive");
  return db.transaction(tx => {
    const entry = tx.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
    if (!entry) throw new NotFound("Entry does not exist");
    requireThat(entry.settlementStatus === "ESTIMATED" && entry.spentCurrency && entry.spentCurrency !== "CNY" &&
      entry.spentAmountMinor && integer(entry.spentAmountMinor) > 0 && ["EXPENSE", "ASSET_BUY"].includes(entry.intentType),
      "Only estimated foreign purchases can be settled");
    const legs = tx.select().from(postings).where(eq(postings.entryId, id)).all();
    const debit = legs.find(p => p.baseAmount > 0);
    requireThat(legs.length === 2 && debit && legs.every(p => p.origCurrency === "CNY") &&
      legs[0].baseAmount === -legs[1].baseAmount, "Settlement requires two balanced CNY postings");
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
          pair.every(p => p.origCurrency === "CNY" && p.origAmount === p.baseAmount && p.fxRate === 1) &&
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
    requireThat(entry.intentType === "EXPENSE", "Only expense entries can be excluded from daily budget");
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
