import { fraction } from "../../src/shared/money";
import { useEffect, useState } from "react";
import type { Asset, journalEntries, postings } from "../../src/db/schema";
import type { getAccrualReport, getBalanceSheet, getCashflowReport } from "../../src/engine/reports";
import type { previewAssetValuation } from "../../src/engine/depreciation";
import type { listAccounts } from "../../src/queries";
export { fraction };
export type { AccountEntry } from "../../src/queries";
export type Account = ReturnType<typeof listAccounts>[number];
export type Entry = typeof journalEntries.$inferSelect;
export type Posting = typeof postings.$inferSelect;
export type ValuedAsset = Asset & { bookValueMinor: number; valuation: ReturnType<typeof previewAssetValuation> };
export type Cashflow = ReturnType<typeof getCashflowReport>;
export type Accrual = ReturnType<typeof getAccrualReport>;
export type Sheet = ReturnType<typeof getBalanceSheet>;

type ApiOptions = { method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown };
// Reserve method and body for options. Wrap payloads containing either key in { body: payload }.
type PostBody = Record<string, unknown> & { method?: never; body?: never };

export async function api<T>(path: string, input?: ApiOptions | PostBody): Promise<T> {
  const { method, body }: ApiOptions = input && ("method" in input || "body" in input)
    ? input
    : { body: input };
  const response = await fetch("/api/" + path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const text = await response.text();
    if (!response.headers.get("content-type")?.includes("application/json"))
      throw new Error(text || response.statusText);
    const failure = JSON.parse(text);
    const detail = failure.issues
      ?.map((issue: { message: string; path: string[] }) =>
        [issue.path.join("."), issue.message].filter(Boolean).join(" — "),
      )
      .join("; ");
    throw new Error(detail ? failure.error + " — " + detail : failure.error);
  }
  return response.status === 204 ? undefined as T : response.json();
}
type Loaded<T> = { data: T; error?: never } | { error: string; data?: never };
export function useLoad<T>(key: string, load: () => Promise<T>) {
  const [state, setState] = useState<{ key: string; value: Loaded<T> }>();
  useEffect(() => {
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
  }, [key]);
  return state?.value;
}
export function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join(
    "-",
  );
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
export const funds = (a: Account) =>
  !a.isArchived && ["CASH", "CHECKING", "SAVING", "CREDIT", "RECEIVABLE", "INVESTMENT"].includes(a.subtype);
export const payment = (a: Account) =>
  !a.isArchived && ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(a.subtype);
export const names = {
  EXPENSE: "Expense",
  INCOME: "Income",
  TRANSFER: "Transfer",
  ASSET_BUY: "Asset purchase",
  ASSET_DISPOSE: "Asset sale",
  DEPRECIATION: "Depreciation",
  INVEST_REVALUE: "Investment update",
  OPENING: "Opening balance",
} as const satisfies Record<Entry["intentType"], import("./i18n").Label>;

export type Bootstrap = {
  accounts: Account[]; cashflow: Cashflow; accrual: Accrual; balanceSheet: Sheet;
  entries: (Entry & { postings: Posting[] })[]; assets: ValuedAsset[];
};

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
