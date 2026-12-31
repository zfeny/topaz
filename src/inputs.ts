import { z } from "zod";
import { methods } from "./shared/money";

const id = z.string().min(1), date = z.iso.date(), month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const name = z.string().trim().min(1);
const rate = z.number().positive().optional(), money = { amountMinor: z.int().positive(), fxRate: rate };
const spend = { actualBaseAmountMinor: z.int().positive().optional(), amountMinor: z.int().positive().optional(), fxRate: rate, spentCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), spentAmountMinor: z.int().positive().optional() };
function validSpend(input: { actualBaseAmountMinor?: number; amountMinor?: number; spentCurrency?: string; spentAmountMinor?: number; fxRate?: number }) {
  if (input.actualBaseAmountMinor !== undefined && !input.spentCurrency) return false;
  if (input.spentCurrency === undefined) return input.spentAmountMinor === undefined && input.amountMinor !== undefined;
  return input.spentAmountMinor !== undefined && input.amountMinor === undefined && input.fxRate === undefined;
}
const spendMessage = "Provide either a payment amount or a card spend currency and amount, not both";
const meta = { entryDate: date, description: z.string().min(1), tags: z.array(z.string()).optional() };
const terms = { name, salvageValueMinor: z.int().nonnegative(),
  usefulLifeMonths: z.int().positive(), deprMethod: z.enum(methods) };
const disposal = { ...meta, receiptAccountId: id, proceedsMinor: z.int().nonnegative(), fxRate: rate };
export const intentSchema = z.union([
  z.strictObject({ ...meta, type: z.literal("EXPENSE"), ...spend, paymentAccountId: id, expenseAccountId: id, excludeFromBudget: z.boolean().optional() }).refine(validSpend, spendMessage),
  z.strictObject({ ...meta, type: z.literal("EXPENSE_REFUND"), ...money, receiptAccountId: id, expenseAccountId: id, excludeFromBudget: z.boolean().optional() }),
  z.strictObject({ ...meta, type: z.literal("INCOME"), ...money, receiptAccountId: id, incomeAccountId: id }),
  z.strictObject({ ...meta, type: z.literal("TRANSFER"), ...money, fromAccountId: id, toAccountId: id, toFxRate: rate }),
  z.strictObject({ ...meta, type: z.literal("ASSET_BUY"), ...spend, paymentAccountId: id, asset: z.strictObject(terms) }).refine(validSpend, spendMessage),
  z.strictObject({ ...disposal, type: z.literal("ASSET_DISPOSE"), assetId: id }),
  z.strictObject({ ...meta, type: z.literal("ASSET_REVALUE"), assetId: id, targetMarketValueMinor: z.int().nonnegative() }),
  z.strictObject({ ...meta, type: z.literal("INVEST_REVALUE"), accountId: id, targetMarketValueMinor: z.int().nonnegative(), fxRate: rate }),
  z.strictObject({ ...meta, type: z.literal("OPENING"), kind: z.literal("ACCOUNT"), accountId: id, amountMinor: z.int().refine(value => value !== 0, "Opening balance must be nonzero."), fxRate: rate }),
  z.strictObject({ ...meta, type: z.literal("OPENING"), kind: z.literal("ASSET"), openingMonth: month,
    asset: z.strictObject({ ...terms, purchaseDate: date, purchasePriceMinor: z.int().positive() }) }),
]);
export const entryFilters = { accountId: id.optional(), fromDate: date.optional(), toDate: date.optional(), q: z.string().max(200).optional() };
export const entryLimit = z.int().min(1).max(200);
export const entryOffset = z.int().nonnegative();
export const range = z.strictObject({ fromDate: date, toDate: date });
export { date, month, id, disposal };
