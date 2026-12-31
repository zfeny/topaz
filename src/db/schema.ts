import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { methods } from "../shared/money";

export { methods };
export const cardTemplates = ["SINGLE", "GLOBAL_CNY", "GLOBAL_BASE", "MULTI_POCKET"] as const;
export const rootTypes = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"] as const;
export const subtypes = ["CASH", "CHECKING", "SAVING", "RECEIVABLE", "INVESTMENT", "FIXED_ORIG", "FIXED_DEPR", "CREDIT", "LOAN", "OPENING_EQUITY", "UNREALIZED_PNL", "DEPRECIATION_EXP", "DISPOSAL_PNL", "OPERATING_INCOME", "OPERATING_EXPENSE"] as const;
export const intentTypes = ["EXPENSE", "EXPENSE_REFUND", "INCOME", "TRANSFER", "ASSET_BUY", "ASSET_DISPOSE", "ASSET_REVALUE", "DEPRECIATION", "INVEST_REVALUE", "OPENING"] as const;
export const cashflowTypes = ["OPERATING", "CAPEX", "ASSET_DISPOSE_CASH", "INVEST_FLOW", "NON_CASH"] as const;
export const goalKinds = ["ASSET_PURCHASE", "EXPENSE"] as const;
export const goalStatuses = ["ACTIVE", "FULFILLED", "CANCELLED"] as const;
export const subscriptionCycles = ["WEEKLY", "MONTHLY", "QUARTERLY", "SEMIANNUAL", "YEARLY", "CUSTOM_MONTHS"] as const;
export const subscriptionStatuses = ["TRIAL", "ACTIVE", "PAUSED", "CANCELLED"] as const;
const statuses = ["ACTIVE", "IDLE", "DISPOSED"] as const;
const id = () => text("id").primaryKey().$defaultFn(() => crypto.randomUUID());
const createdAt = () => text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`);
function allowed(column: AnySQLiteColumn, values: readonly string[]) {
  return check(`valid_${column.name}`, sql`${column} in (${sql.raw(values.map(v => `'${v}'`).join(","))})`);
}
function minor(name: string) { return integer(name).notNull(); }
function safeInteger(column: AnySQLiteColumn) {
  return check(`integer_${column.name}`, sql`typeof(${column}) = 'integer' and abs(${column}) <= 9007199254740991`);
}

export const accounts = sqliteTable("accounts", {
  id: id(), name: text().notNull(),
  parentId: text("parent_id").references((): AnySQLiteColumn => accounts.id),
  rootType: text("root_type", { enum: rootTypes }).notNull(),
  subtype: text({ enum: subtypes }).notNull(), currency: text().notNull(),
  cardTemplate: text("card_template", { enum: cardTemplates }).notNull().default("SINGLE"),
  fxMarkupBps: integer("fx_markup_bps").notNull().default(0),
  walletGroup: text("wallet_group"),
  includeInLiquid: integer("include_in_liquid", { mode: "boolean" }).notNull(),
  isArchived: integer("is_archived", { mode: "boolean" }).notNull().default(false),
  createdAt: createdAt(),
}, t => [allowed(t.rootType, rootTypes), allowed(t.subtype, subtypes)]);

export const journalEntries = sqliteTable("journal_entries", {
  id: id(), entryDate: text("entry_date").notNull(), description: text().notNull(),
  intentType: text("intent_type", { enum: intentTypes }).notNull(),
  cashflowType: text("cashflow_type", { enum: cashflowTypes }).notNull(),
  settlementStatus: text("settlement_status", { enum: ["SETTLED", "ESTIMATED"] }).notNull().default("SETTLED"),
  spentCurrency: text("spent_currency"), spentAmountMinor: integer("spent_amount_minor"),
  excludeFromBudget: integer("exclude_from_budget", { mode: "boolean" }).notNull().default(false),
  subscriptionId: text("subscription_id"),
  sourceIntentJson: text("source_intent_json").notNull(),
  tags: text().notNull().default("[]"), createdAt: createdAt(),
}, t => [allowed(t.intentType, intentTypes), allowed(t.cashflowType, cashflowTypes), index("journal_date").on(t.entryDate)]);

export const postings = sqliteTable("postings", {
  id: id(), entryId: text("entry_id").notNull().references(() => journalEntries.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull().references(() => accounts.id),
  origCurrency: text("orig_currency").notNull(), origAmount: minor("orig_amount"),
  fxRate: real("fx_rate").notNull(), baseAmount: minor("base_amount"),
}, t => [index("posting_entry").on(t.entryId), index("posting_account").on(t.accountId),
  safeInteger(t.origAmount), safeInteger(t.baseAmount), check("positive_fx", sql`${t.fxRate} > 0`)]);

export const fixedAssets = sqliteTable("fixed_assets", {
  id: id(), name: text().notNull(),
  origAccountId: text("orig_account_id").notNull().unique().references(() => accounts.id),
  deprAccountId: text("depr_account_id").notNull().unique().references(() => accounts.id),
  purchaseDate: text("purchase_date").notNull(), purchasePriceMinor: minor("purchase_price_minor"),
  salvageValueMinor: minor("salvage_value_minor"), usefulLifeMonths: integer("useful_life_months").notNull(),
  deprMethod: text("depr_method", { enum: methods }).notNull(), status: text({ enum: statuses }).notNull().default("ACTIVE"),
  disposedDate: text("disposed_date"), disposedProceedsMinor: integer("disposed_proceeds_minor"),
  lastDeprMonth: text("last_depr_month"), createdAt: createdAt(),
  // Restore the exact pre-settlement state when a disposal is explicitly reversed.
  preDisposalMonth: text("pre_disposal_month"), preDisposalStatus: text("pre_disposal_status", { enum: ["ACTIVE", "IDLE"] }),
}, t => [allowed(t.deprMethod, methods), allowed(t.status, statuses), safeInteger(t.purchasePriceMinor),
  safeInteger(t.salvageValueMinor), check("asset_terms", sql`${t.salvageValueMinor} >= 0 and ${t.salvageValueMinor} <= ${t.purchasePriceMinor} and ${t.usefulLifeMonths} > 0`)]);

export const exchangeRates = sqliteTable("exchange_rates", {
  date: text().notNull(), fromCurrency: text("from_currency").notNull(),
  toCurrency: text("to_currency").notNull(), rate: real().notNull(),
}, t => [primaryKey({ columns: [t.date, t.fromCurrency, t.toCurrency] }), check("positive_rate", sql`${t.rate} > 0`)]);

export const appSettings = sqliteTable("app_settings", {
  key: text().primaryKey(),
  value: text().notNull(),
});

export const savingsGoals = sqliteTable("savings_goals", {
  id: id(),
  name: text().notNull(),
  kind: text({ enum: goalKinds }).notNull(),
  targetMinor: minor("target_minor"),
  targetDate: text("target_date"),
  status: text({ enum: goalStatuses }).notNull().default("ACTIVE"),
  sourceAssetId: text("source_asset_id").references(() => fixedAssets.id, { onDelete: "set null" }),
  fulfilledEntryId: text("fulfilled_entry_id").references(() => journalEntries.id, { onDelete: "set null" }),
  fulfilledAssetId: text("fulfilled_asset_id").references(() => fixedAssets.id, { onDelete: "set null" }),
  fulfilledDate: text("fulfilled_date"),
  notes: text().notNull().default(""),
  createdAt: createdAt(),
}, t => [
  allowed(t.kind, goalKinds),
  allowed(t.status, goalStatuses),
  check("integer_target_minor", sql`typeof(${t.targetMinor}) = 'integer' and ${t.targetMinor} > 0 and ${t.targetMinor} <= 9007199254740991`),
]);

export const savingsGoalEvents = sqliteTable("savings_goal_events", {
  id: id(),
  goalId: text("goal_id").notNull().references(() => savingsGoals.id, { onDelete: "cascade" }),
  eventDate: text("event_date").notNull(),
  deltaMinor: minor("delta_minor"),
  note: text().notNull().default(""),
  linkedEntryId: text("linked_entry_id").references(() => journalEntries.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, t => [
  index("goal_events_goal_date").on(t.goalId, t.eventDate),
  check("integer_delta_minor", sql`typeof(${t.deltaMinor}) = 'integer' and ${t.deltaMinor} != 0 and abs(${t.deltaMinor}) <= 9007199254740991`),
]);

export const subscriptions = sqliteTable("subscriptions", {
  id: id(),
  name: text().notNull(),
  amountMinor: minor("amount_minor"),
  currency: text().notNull(),
  billingCycle: text("billing_cycle", { enum: subscriptionCycles }).notNull().default("MONTHLY"),
  cycleMonths: integer("cycle_months").notNull().default(1),
  nextBillingDate: text("next_billing_date").notNull(),
  lastBilledDate: text("last_billed_date"),
  lastBilledEntryId: text("last_billed_entry_id").references(() => journalEntries.id, { onDelete: "set null" }),
  paymentAccountId: text("payment_account_id").notNull().references(() => accounts.id),
  expenseAccountId: text("expense_account_id").notNull().references(() => accounts.id),
  autoPost: integer("auto_post", { mode: "boolean" }).notNull().default(false),
  isEssential: integer("is_essential", { mode: "boolean" }).notNull().default(false),
  status: text({ enum: subscriptionStatuses }).notNull().default("ACTIVE"),
  trialEndDate: text("trial_end_date"),
  notes: text().notNull().default(""),
  createdAt: createdAt(),
}, t => [
  allowed(t.billingCycle, subscriptionCycles),
  allowed(t.status, subscriptionStatuses),
  check("integer_sub_amount_minor", sql`typeof(${t.amountMinor}) = 'integer' and ${t.amountMinor} > 0 and ${t.amountMinor} <= 9007199254740991`),
  check("positive_cycle_months", sql`typeof(${t.cycleMonths}) = 'integer' and ${t.cycleMonths} >= 1 and ${t.cycleMonths} <= 120`),
  index("subscriptions_next_billing").on(t.status, t.nextBillingDate),
]);

export type Account = typeof accounts.$inferSelect;
export type Asset = typeof fixedAssets.$inferSelect;
export type SavingsGoal = typeof savingsGoals.$inferSelect;
export type SavingsGoalEvent = typeof savingsGoalEvents.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
