import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db";
import { exchangeRates } from "../db/schema";
import { DomainError, getAccount, NotFound, requireThat } from "./domain";
import type { Intent } from "./intents";

export class FxUnavailable extends DomainError {}
const rates = z.record(z.string().regex(/^[A-Z]{3}$/), z.number().positive().refine(value => Number.isFinite(1 / value)));
const liveTable = z.object({ result: z.literal("success"), base_code: z.literal("CNY"), rates })
  .refine(table => table.rates.CNY === 1);
const historicalTable = z.object({ base: z.literal("CNY"), date: z.iso.date(), rates })
  .refine(table => Object.keys(table.rates).length > 0 && (table.rates.CNY === undefined || table.rates.CNY === 1));
const pending = new WeakMap<DB, Map<string, Promise<void>>>();
export function cachedRate(db: DB, currency: string, date: string) {
  return db
    .select()
    .from(exchangeRates)
    .where(
      and(
        eq(exchangeRates.date, date),
        eq(exchangeRates.fromCurrency, currency),
        eq(exchangeRates.toCurrency, "CNY"),
      ),
    )
    .get()?.rate;
}
async function cacheTable(db: DB, date: string) {
  const historical = date < new Date().toISOString().slice(0, 10);
  const url = historical ? `https://api.frankfurter.dev/v1/${date}?base=CNY`
    : process.env.FX_FEED_URL ?? "https://open.er-api.com/v6/latest/CNY";
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(8000),
    });
  } catch (cause) {
    throw new FxUnavailable("CNY exchange rate feed is unreachable", { cause });
  }
  if (!response.ok) throw new FxUnavailable(`CNY exchange rate feed returned HTTP ${response.status}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new FxUnavailable("Unreadable exchange rate feed", { cause });
  }
  // On non-trading days Frankfurter returns the preceding business day's fixing.
  const parsed = historical ? historicalTable.safeParse(payload) : liveTable.safeParse(payload);
  if (!parsed.success || ("date" in parsed.data && parsed.data.date > date))
    throw new FxUnavailable("Invalid CNY exchange rate table");
  const rows = Object.entries({ ...parsed.data.rates, CNY: 1 }).map(([fromCurrency, units]) => ({
    date, fromCurrency, toCurrency: "CNY", rate: 1 / units,
  }));
  db.insert(exchangeRates).values(rows).onConflictDoNothing().run();
}

export async function resolveRate(db: DB, currency: string, date: string) {
  if (currency === "CNY") return { currency, date, rate: 1, source: "base" };
  const cached = cachedRate(db, currency, date);
  if (cached !== undefined) return { currency, date, rate: cached, source: "cache" };
  // The CNY identity row marks a complete table. Older caches may contain individual currencies only.
  if (cachedRate(db, "CNY", date) === undefined) {
    const requests = pending.get(db) ?? new Map<string, Promise<void>>();
    pending.set(db, requests);
    if (!requests.has(date)) requests.set(date, cacheTable(db, date).finally(() => requests.delete(date)));
    await requests.get(date);
  }
  const rate = cachedRate(db, currency, date);
  if (rate === undefined) throw new NotFound(`No FX quote for ${currency}/CNY on ${date}`);
  return { currency, date, rate, source: "live" };
}

// The synchronous kernel reads missing leg rates from the dated cache under its write transaction.
export async function prepareIntent(db: DB, intent: Intent) {
  if (intent.type === "OPENING" && intent.kind === "ASSET") return;
  const primary =
    "paymentAccountId" in intent
      ? intent.paymentAccountId
      : "receiptAccountId" in intent
        ? intent.receiptAccountId
        : intent.type === "TRANSFER"
          ? intent.fromAccountId
          : intent.accountId;
  const currency = getAccount(db, primary).currency;
  const needed = new Set<string>();
  if ("paymentAccountId" in intent && intent.spentCurrency) {
    requireThat(currency === "CNY", "Card spend currency requires a CNY payment account");
    if (intent.actualBaseAmountMinor === undefined) needed.add(intent.spentCurrency);
  }
  if (intent.fxRate === undefined) needed.add(currency);
  const other =
    intent.type === "TRANSFER"
      ? intent.toAccountId
      : intent.type === "EXPENSE"
        ? intent.expenseAccountId
        : intent.type === "INCOME"
          ? intent.incomeAccountId
          : undefined;
  if (other) {
    const dest = getAccount(db, other).currency;
    if (dest !== currency && !(intent.type === "TRANSFER" && intent.toFxRate !== undefined)) needed.add(dest);
  }
  await Promise.all([...needed].map((c) => resolveRate(db, c, intent.entryDate)));
}
