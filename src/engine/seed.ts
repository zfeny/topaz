import type { DB } from "../db";
import { accounts, type Account } from "../db/schema";

export const roots = {
  CASH: "ASSET", CHECKING: "ASSET", SAVING: "ASSET", RECEIVABLE: "ASSET", INVESTMENT: "ASSET",
  FIXED_ORIG: "ASSET", FIXED_DEPR: "ASSET", CREDIT: "LIABILITY", OPENING_EQUITY: "EQUITY",
  UNREALIZED_PNL: "EQUITY", DEPRECIATION_EXP: "EXPENSE", DISPOSAL_PNL: "INCOME",
  OPERATING_INCOME: "INCOME", OPERATING_EXPENSE: "EXPENSE",
} as const satisfies Record<Account["subtype"], Account["rootType"]>;
export const liquidTypes: readonly Account["subtype"][] = ["CASH", "CHECKING", "SAVING", "CREDIT"];
export function seed(db: DB) {
  const hasAccounts = Boolean(db.select({ id: accounts.id }).from(accounts).limit(1).get());
  const defaultFunds: [string, string, Account["subtype"]][] = hasAccounts
    ? []
    : [
        ["cash", "Cash", "CASH"], ["checking", "Checking", "CHECKING"], ["saving", "Saving", "SAVING"],
        ["receivable", "Receivable", "RECEIVABLE"], ["investment", "Investment", "INVESTMENT"],
        ["credit", "Credit", "CREDIT"],
      ];
  const chart: [string, string, Account["subtype"]][] = [
    ...defaultFunds,
    ["opening-equity", "Opening Equity", "OPENING_EQUITY"],
    ["unrealized-pnl", "Unrealized PnL", "UNREALIZED_PNL"], ["depreciation-exp", "Depreciation Expense", "DEPRECIATION_EXP"],
    ["disposal-pnl", "Disposal PnL", "DISPOSAL_PNL"], ["income", "Income", "OPERATING_INCOME"],
    ...([
      ["expense-01", "Basic"],
      ["expense-02", "Lifestyle"],
      ["expense-03", "Health"],
      ["expense-04", "Leisure"],
      ["expense-05", "Growth"],
    ] as const).map(([id, name]): [string, string, "OPERATING_EXPENSE"] => [id, name, "OPERATING_EXPENSE"]),
  ];
  db.insert(accounts).values(chart.map(([id, name, subtype]) => ({
    id, name, rootType: roots[subtype], subtype, currency: "CNY", includeInLiquid: liquidTypes.includes(subtype),
  }))).onConflictDoNothing({ target: accounts.id }).run();
}

export { seed as seedDefaultAccounts };
