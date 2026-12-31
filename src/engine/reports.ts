import { and, between, eq, inArray, lte, sql } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, journalEntries, postings } from "../db/schema";
import { exact, integer, requireThat, validDate } from "./domain";
import { liquidTypes } from "./seed";

function period(from: string, to: string) {
  requireThat(validDate(from) <= validDate(to), "Inverted reporting period");
  return between(journalEntries.entryDate, from, to);
}
const amount = sql<number>`sum(${postings.baseAmount})`;
const byEntry = eq(postings.entryId, journalEntries.id);
const byAccount = eq(postings.accountId, accounts.id);
const total = (...values: number[]) => exact(values.reduce((s, n) => s + BigInt(integer(n)), 0n));

export function getCashflowReport(db: DB, fromDate: string, toDate: string) {
  const rows = db.select({
    flow: journalEntries.cashflowType,
    excluded: journalEntries.excludeFromBudget,
    amount,
    outflow: sql<number>`sum(case when ${journalEntries.intentType} = 'EXPENSE_REFUND' then -${postings.baseAmount} when ${postings.baseAmount} < 0 then -${postings.baseAmount} else 0 end)`,
  }).from(postings)
    .innerJoin(journalEntries, byEntry).innerJoin(accounts, byAccount).where(and(period(fromDate, toDate),
      inArray(journalEntries.cashflowType, ["OPERATING", "CAPEX", "ASSET_DISPOSE_CASH"]),
      inArray(accounts.subtype, [...liquidTypes]))).groupBy(journalEntries.cashflowType, journalEntries.excludeFromBudget).all();
  const report = { operating: 0, capex: 0, assetDisposeCash: 0 };
  let operatingSpend = 0, regularSpend = 0, extraordinarySpend = 0;
  for (const row of rows) {
    const amt = integer(row.amount);
    const out = integer(row.outflow);
    if (row.flow === "OPERATING") {
      operatingSpend = total(operatingSpend, out);
      if (row.excluded) extraordinarySpend = total(extraordinarySpend, out);
      else regularSpend = total(regularSpend, out);
      report.operating = total(report.operating, amt);
    }
    if (row.flow === "CAPEX") report.capex = total(report.capex, amt);
    if (row.flow === "ASSET_DISPOSE_CASH") report.assetDisposeCash = total(report.assetDisposeCash, amt);
  }
  return { ...report, operatingSpend, regularSpend, extraordinarySpend, netCashflow: total(...Object.values(report)) };
}
export function getAccrualReport(db: DB, fromDate: string, toDate: string) {
  const rows = db.select({
    subtype: accounts.subtype,
    excluded: journalEntries.excludeFromBudget,
    amount,
  }).from(postings)
    .innerJoin(journalEntries, byEntry).innerJoin(accounts, byAccount).where(and(period(fromDate, toDate),
      inArray(journalEntries.intentType, ["EXPENSE", "EXPENSE_REFUND", "INCOME", "DEPRECIATION", "ASSET_DISPOSE"]),
      inArray(accounts.subtype, ["OPERATING_INCOME", "OPERATING_EXPENSE", "DEPRECIATION_EXP", "DISPOSAL_PNL"])))
    .groupBy(accounts.subtype, journalEntries.excludeFromBudget).all();
  const report = { operatingIncome: 0, operatingExpense: 0, regularExpense: 0, extraordinaryExpense: 0, depreciation: 0, disposalPnl: 0 };
  for (const row of rows) {
    const amt = integer(row.amount);
    if (row.subtype === "OPERATING_INCOME") report.operatingIncome = total(report.operatingIncome, -amt);
    if (row.subtype === "OPERATING_EXPENSE") {
      report.operatingExpense = total(report.operatingExpense, amt);
      if (row.excluded) report.extraordinaryExpense = total(report.extraordinaryExpense, amt);
      else report.regularExpense = total(report.regularExpense, amt);
    }
    if (row.subtype === "DEPRECIATION_EXP") report.depreciation = total(report.depreciation, amt);
    if (row.subtype === "DISPOSAL_PNL") report.disposalPnl = total(report.disposalPnl, -amt);
  }
  return { ...report, netIncome: total(report.operatingIncome, report.disposalPnl, -report.operatingExpense, -report.depreciation) };
}
export function getBalanceSheet(db: DB, asOfDate: string) {
  const rows = db.select({ subtype: accounts.subtype, liquid: accounts.includeInLiquid, amount }).from(postings)
    .innerJoin(journalEntries, byEntry).innerJoin(accounts, byAccount)
    .where(and(lte(journalEntries.entryDate, validDate(asOfDate)), inArray(accounts.rootType, ["ASSET", "LIABILITY"])))
    .groupBy(accounts.subtype, accounts.includeInLiquid).all();
  const liquid = { CASH: 0, CHECKING: 0, SAVING: 0, CREDIT: 0 };
  let receivable = 0, investmentNet = 0, fixedNet = 0, loanNet = 0;
  let netWorth = 0n;
  for (const row of rows) {
    const value = integer(row.amount);
    netWorth += BigInt(value);
    switch (row.subtype) {
      case "CASH": case "CHECKING": case "SAVING": case "CREDIT":
        if (row.liquid) liquid[row.subtype] = value;
        break;
      case "LOAN": loanNet = total(loanNet, value); break;
      case "RECEIVABLE": receivable = total(receivable, value); break;
      case "INVESTMENT": investmentNet = total(investmentNet, value); break;
      case "FIXED_ORIG": case "FIXED_DEPR": fixedNet = total(fixedNet, value); break;
    }
  }
  return { liquid, liquidNetWorth: total(...Object.values(liquid)), receivable, investmentNet, fixedNet, loanNet, netWorth: exact(netWorth) };
}

export { getPeriodReport, type BalanceSheetGroupKey, type PeriodExpenseCategoryNode, type PeriodReport } from "./period-report";
