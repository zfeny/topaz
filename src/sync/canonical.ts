import { z } from "zod";
import type { exportLedger } from "../queries";
import { sha256Hex } from "./crypto";

export const remoteSyncMetaSchema = z.object({
  revision: z.number().int().min(0),
  snapshotSha256: z.string().min(1),
  updatedAt: z.string(),
  deviceId: z.string().min(1),
  entryCount: z.number().int().min(0),
  isEmpty: z.boolean().optional(),
  serverVersion: z.string().optional(),
});

export type RemoteSyncMeta = z.infer<typeof remoteSyncMetaSchema>;

type SnapshotLike = {
  baseCurrency?: string;
  accounts: Array<{ id: string; [k: string]: unknown }>;
  entries: Array<{ id: string; [k: string]: unknown }>;
  postings: Array<{ id: string; [k: string]: unknown }>;
  assets: Array<{ id: string; [k: string]: unknown }>;
  fxRates: Array<{ date: string; fromCurrency: string; toCurrency: string; [k: string]: unknown }>;
  settings?: { monthlyBudgetMinor?: number; [k: string]: unknown };
  firePlan?: unknown;
  goals?: Array<{ id: string; [k: string]: unknown }>;
  goalEvents?: Array<{ id: string; [k: string]: unknown }>;
  subscriptions?: Array<{ id: string; [k: string]: unknown }>;
};

const STARTER_ACCOUNT_IDS = new Set([
  "opening-equity",
  "unrealized-pnl",
  "fx-pnl",
  "depreciation-exp",
  "disposal-pnl",
  "income",
  "expense-01",
  "expense-02",
  "expense-03",
  "expense-04",
  "expense-05",
  "cash",
  "checking",
  "saving",
  "receivable",
  "investment",
  "credit",
]);

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = stableSortValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

function byId(a: { id: string }, b: { id: string }) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function byFxKey(
  a: { date: string; fromCurrency: string; toCurrency: string },
  b: { date: string; fromCurrency: string; toCurrency: string },
) {
  const ka = `${a.date}|${a.fromCurrency}|${a.toCurrency}`;
  const kb = `${b.date}|${b.fromCurrency}|${b.toCurrency}`;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * Produce a strictly deterministic canonical JSON string for a ledger snapshot.
 * Row ordering, object key insertion order, and exportedAt never affect the hash.
 */
export function canonicalSnapshotJson(
  snapshot: ReturnType<typeof exportLedger> | SnapshotLike,
): string {
  const normalized = {
    baseCurrency: snapshot.baseCurrency ?? "CNY",
    accounts: [...snapshot.accounts].sort(byId),
    entries: [...snapshot.entries].sort(byId),
    postings: [...snapshot.postings].sort(byId),
    assets: [...snapshot.assets].sort(byId),
    fxRates: [...snapshot.fxRates].sort(byFxKey),
    settings: snapshot.settings ?? {},
    firePlan: snapshot.firePlan ?? null,
    goals: [...(snapshot.goals ?? [])].sort(byId),
    goalEvents: [...(snapshot.goalEvents ?? [])].sort(byId),
    subscriptions: [...(snapshot.subscriptions ?? [])].sort(byId),
  };
  return JSON.stringify(stableSortValue(normalized));
}

export async function snapshotHash(
  snapshot: ReturnType<typeof exportLedger> | SnapshotLike,
): Promise<string> {
  return sha256Hex(canonicalSnapshotJson(snapshot));
}

/**
 * True when a ledger has never recorded user data (no entries, assets, goals,
 * budget, or user-created accounts beyond seeded system/starter accounts).
 */
export function isFreshEmptyLedger(
  snapshot: ReturnType<typeof exportLedger> | SnapshotLike,
): boolean {
  if (snapshot.entries.length > 0) return false;
  if (snapshot.assets.length > 0) return false;
  if ((snapshot.goals?.length ?? 0) > 0) return false;
  if ((snapshot.goalEvents?.length ?? 0) > 0) return false;
  if ((snapshot.subscriptions?.length ?? 0) > 0) return false;
  if (snapshot.settings?.monthlyBudgetMinor && snapshot.settings.monthlyBudgetMinor > 0) return false;
  return snapshot.accounts.every((a) => STARTER_ACCOUNT_IDS.has(a.id));
}
