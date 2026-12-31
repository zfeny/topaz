import { fraction } from "../../src/shared/money";
import { useEffect, useState } from "react";
import { runtimeFetch } from "./runtime";
import type { Asset, journalEntries, postings } from "../../src/db/schema";
import type { getAccrualReport, getBalanceSheet, getCashflowReport, getPeriodReport } from "../../src/engine/reports";
import type { FirePlanConfig, FireSummary } from "../../src/engine/fire";
import type { GoalsOverview, GoalView } from "../../src/engine/goals";
import type { SubscriptionCycle, SubscriptionStatus, SubscriptionSummary, SubscriptionView } from "../../src/engine/subscriptions";
import type { previewAssetValuation } from "../../src/engine/depreciation";
import type { listAccounts, UserSettings } from "../../src/queries";
export { fraction };
export type { AccountEntry, UserSettings } from "../../src/queries";
export type { FirePlanConfig, FireSummary, GoalsOverview, GoalView };
export type { SubscriptionCycle, SubscriptionStatus, SubscriptionSummary, SubscriptionView };
export type SubscriptionBundle = { items: SubscriptionView[]; summary: SubscriptionSummary };
export type GoalsOverviewBundle = { fire: FireSummary; goals: GoalsOverview };
export type Account = ReturnType<typeof listAccounts>[number];
export type Entry = typeof journalEntries.$inferSelect;
export type Posting = typeof postings.$inferSelect;
export type ValuedAsset = Asset & { bookValueMinor: number; valuation: ReturnType<typeof previewAssetValuation> };
export type Cashflow = ReturnType<typeof getCashflowReport>;
export type Accrual = ReturnType<typeof getAccrualReport>;
export type Sheet = ReturnType<typeof getBalanceSheet>;
export type PeriodReportData = ReturnType<typeof getPeriodReport>;

type ApiOptions = { method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown };
// Reserve method and body for options. Wrap payloads containing either key in { body: payload }.
type PostBody = Record<string, unknown> & { method?: never; body?: never };

export async function api<T>(path: string, input?: ApiOptions | PostBody): Promise<T> {
  const { method, body }: ApiOptions =
    input && ("method" in input || "body" in input) ? input : { body: input };
  const response = await runtimeFetch(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    ...(body !== undefined && {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const text = await response.text();
    if (!response.headers.get("content-type")?.includes("application/json"))
      throw new Error(text || response.statusText);
    const failure = JSON.parse(text);
    const detail = failure.issues
      ?.map((issue: { message: string; path: string[] }) => {
        const field = issue.path.join(".");
        if ((field === "amountMinor" || field === "spentAmountMinor") && /greater than 0|>0/i.test(issue.message)) {
          return "Amount must be greater than 0";
        }
        if (field === "targetMarketValueMinor" && />=0/i.test(issue.message)) {
          return "Market value cannot be negative";
        }
        if (field === "proceedsMinor" && />=0/i.test(issue.message)) {
          return "Sale proceeds cannot be negative";
        }
        if (/currency/i.test(field)) {
          return issue.message;
        }
        return issue.message;
      })
      .join("; ");
    throw new Error(detail || failure.error);
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

type Loaded<T> = { data: T; error?: never } | { error: string; data?: never };

export type LoadState<T> = {
  data?: T;
  error?: string;
  loading: boolean;
  stale: boolean;
  loadedKey?: string;
};

export function useLoad<T>(
  key: string,
  load: () => Promise<T>,
  options: { keepPrevious?: boolean; enabled?: boolean; initialData?: T } = {},
): LoadState<T> {
  const { keepPrevious = false, enabled = true, initialData } = options;
  const [state, setState] = useState<{ key: string; value: Loaded<T> } | undefined>(() =>
    initialData !== undefined ? { key, value: { data: initialData } } : undefined,
  );
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    load().then(
      (data) => {
        if (active) setState({ key, value: { data } });
      },
      (err) => {
        if (active) setState({ key, value: { error: String(err.message || err) } });
      },
    );
    return () => {
      active = false;
    };
  }, [key, enabled]);

  if (!enabled) {
    return { loading: false, stale: false };
  }
  const matched = state?.key === key;
  if (matched) {
    return {
      data: state.value.data,
      error: state.value.error,
      loading: false,
      stale: false,
      loadedKey: state.key,
    };
  }
  if (keepPrevious && state) {
    return {
      data: state.value.data,
      error: state.value.error,
      loading: true,
      stale: true,
      loadedKey: state.key,
    };
  }
  return { loading: true, stale: Boolean(state), loadedKey: state?.key };
}

export function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join(
    "-",
  );
}

export function currentMonth() {
  return today().slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number);
  const total = year * 12 + (mon - 1) + delta;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
}

export function isFutureMonth(month: string): boolean {
  return month > currentMonth();
}

export function period(month: string) {
  const end = new Date(month + "-01T12:00:00Z");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const toDate = end.toISOString().slice(0, 10);
  return {
    range: new URLSearchParams({ fromDate: month + "-01", toDate }).toString(),
    asOf: month === today().slice(0, 7) ? today() : toDate,
  };
}

export function minorUnits(value: string, currency: string) {
  const digits = fraction(currency);
  if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error("Enter a valid amount.");
  const [whole, decimal = ""] = value.replace("-", "").split(".");
  if (decimal.length > digits) throw new Error(`${currency} supports ${digits} decimal places.`);
  const minor = Number(whole + decimal.padEnd(digits, "0")) * (value.startsWith("-") ? -1 : 1);
  if (!Number.isSafeInteger(minor)) throw new Error("Amount exceeds the supported range.");
  return minor;
}

export function decimalAmount(minor: number, currency: string) {
  const digits = fraction(currency);
  if (!digits) return String(Math.round(minor));
  const rounded = Math.round(minor);
  const amount = String(Math.abs(rounded)).padStart(digits + 1, "0");
  return (rounded < 0 ? "-" : "") + amount.slice(0, -digits) + "." + amount.slice(-digits);
}

export function currencyStep(currency: string): string {
  const digits = fraction(currency);
  return digits === 0 ? "1" : `0.${"0".repeat(digits - 1)}1`;
}

export const funds = (a: Account) =>
  !a.isArchived && ["CASH", "CHECKING", "SAVING", "CREDIT", "LOAN", "RECEIVABLE", "INVESTMENT"].includes(a.subtype);
export const payment = (a: Account) =>
  !a.isArchived && ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(a.subtype);

export const names = {
  EXPENSE: "Expense",
  EXPENSE_REFUND: "Expense refund",
  INCOME: "Income",
  TRANSFER: "Transfer",
  ASSET_BUY: "Asset purchase",
  ASSET_DISPOSE: "Asset sale",
  ASSET_REVALUE: "Asset valuation",
  DEPRECIATION: "Depreciation",
  INVEST_REVALUE: "Investment update",
  OPENING: "Opening balance",
} as const satisfies Record<Entry["intentType"], import("./i18n").Label>;

export type Bootstrap = {
  accounts: Account[];
  asOfBalances?: Record<string, number>;
  asOfOrigBalances?: Record<string, number>;
  cashflow: Cashflow;
  accrual: Accrual;
  balanceSheet: Sheet;
  entries: (Entry & { postings: Posting[] })[];
  assets: ValuedAsset[];
  settings?: UserSettings;
  subscriptionSummary?: SubscriptionSummary;
};

export function entryTotalMinor(entry: Bootstrap["entries"][number]) {
  if (entry.intentType === "ASSET_DISPOSE") {
    const { receiptAccountId } = JSON.parse(entry.sourceIntentJson);
    return entry.postings.find((p) => p.accountId === receiptAccountId)!.baseAmount;
  }
  if (entry.intentType === "OPENING") {
    // Opening equity offsets the net carrying value, including accumulated depreciation.
    return Math.abs(entry.postings.find((p) => p.accountId === "opening-equity")!.baseAmount);
  }
  return entry.postings.reduce(
    (sum, p) => sum + (p.accountId === "fx-pnl" ? 0 : Math.max(0, p.baseAmount)),
    0,
  );
}

export function walletGroups(accounts: Account[]) {
  const groups = new Map<string, Account[]>();
  for (const account of accounts) {
    if (account.walletGroup === null) continue;
    const group = groups.get(account.walletGroup);
    if (group) group.push(account);
    else groups.set(account.walletGroup, [account]);
  }
  return groups;
}
