import { eq } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, appSettings, type Account } from "../db/schema";

export const roots = {
  CASH: "ASSET", CHECKING: "ASSET", SAVING: "ASSET", RECEIVABLE: "ASSET", INVESTMENT: "ASSET",
  FIXED_ORIG: "ASSET", FIXED_DEPR: "ASSET", CREDIT: "LIABILITY", OPENING_EQUITY: "EQUITY",
  UNREALIZED_PNL: "EQUITY", DEPRECIATION_EXP: "EXPENSE", DISPOSAL_PNL: "INCOME",
  OPERATING_INCOME: "INCOME", OPERATING_EXPENSE: "EXPENSE",
} as const satisfies Record<Account["subtype"], Account["rootType"]>;
export const liquidTypes: readonly Account["subtype"][] = ["CASH", "CHECKING", "SAVING", "CREDIT"];

export function seed(db: DB) {
  const systemChart: [string, string, Account["subtype"]][] = [
    ["opening-equity", "Opening Equity", "OPENING_EQUITY"],
    ["unrealized-pnl", "Unrealized PnL", "UNREALIZED_PNL"],
    ["fx-pnl", "FX Gain/Loss", "UNREALIZED_PNL"],
    ["depreciation-exp", "Depreciation Expense", "DEPRECIATION_EXP"],
    ["disposal-pnl", "Disposal PnL", "DISPOSAL_PNL"],
  ];

  const alreadySeeded = Boolean(
    db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, "seeded_defaults")).get(),
  );
  const hasAccounts = Boolean(db.select({ id: accounts.id }).from(accounts).limit(1).get());

  const defaultsChart: [string, string, Account["subtype"]][] =
    alreadySeeded || hasAccounts
      ? []
      : [
          ["cash", "Cash", "CASH"],
          ["checking", "Checking", "CHECKING"],
          ["saving", "Saving", "SAVING"],
          ["receivable", "Receivable", "RECEIVABLE"],
          ["investment", "Investment", "INVESTMENT"],
          ["credit", "Credit", "CREDIT"],
          ["income", "Income", "OPERATING_INCOME"],
          ["expense-01", "Basic", "OPERATING_EXPENSE"],
          ["expense-02", "Lifestyle", "OPERATING_EXPENSE"],
          ["expense-03", "Health", "OPERATING_EXPENSE"],
          ["expense-04", "Leisure", "OPERATING_EXPENSE"],
          ["expense-05", "Growth", "OPERATING_EXPENSE"],
        ];

  const chart = [...systemChart, ...defaultsChart];
  db.insert(accounts).values(chart.map(([id, name, subtype]) => ({
    id, name, rootType: roots[subtype], subtype, currency: "CNY", includeInLiquid: liquidTypes.includes(subtype),
  }))).onConflictDoNothing({ target: accounts.id }).run();

  if (!alreadySeeded) {
    db.insert(appSettings).values({ key: "seeded_defaults", value: "1" }).onConflictDoNothing().run();
  }
}

export { seed as seedDefaultAccounts };
