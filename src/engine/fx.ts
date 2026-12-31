import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "../db";
import { appSettings, exchangeRates } from "../db/schema";
import { DomainError, getAccount, getBaseCurrency, ledgerDate, NotFound, requireThat } from "./domain";
import type { Intent } from "./intents";

export const fxProviders = [
  "EXCHANGERATE_API",
  "FRANKFURTER",
  "FAWAZ_CDN",
  "CUSTOM",
  "MANUAL",
] as const;

export type FxProvider = (typeof fxProviders)[number];

export class FxUnavailable extends DomainError {}
const rates = z.record(z.string().regex(/^[A-Z]{3}$/), z.number().positive().refine(value => Number.isFinite(1 / value)));
function liveTableFor(baseCurrency: string) {
  return z.object({ result: z.literal("success"), base_code: z.literal(baseCurrency), rates })
    .refine(table => table.rates[baseCurrency] === 1);
}
function historicalTableFor(baseCurrency: string) {
  return z.object({ base: z.literal(baseCurrency), date: z.iso.date(), rates })
    .refine(table => Object.keys(table.rates).length > 0 && (table.rates[baseCurrency] === undefined || table.rates[baseCurrency] === 1));
}
function fawazTableFor(baseCurrency: string) {
  const key = baseCurrency.toLowerCase();
  return z.object({
    date: z.iso.date(),
  }).catchall(z.unknown()).refine(
    obj => typeof obj[key] === "object" && obj[key] !== null && !Array.isArray(obj[key]),
  );
}
const pending = new WeakMap<DB, Map<string, ReturnType<typeof loadTable>>>();
export type RateTable = (typeof exchangeRates.$inferInsert)[];
type StageTable = (rows: RateTable) => void;

export function isValidCustomFxUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function getFxConfig(db: DB): { provider: FxProvider; customUrl: string } {
  const providerRow = db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, "fx_provider"))
    .get()?.value;
  const customUrl = db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, "fx_custom_url"))
    .get()?.value ?? "";
  const provider: FxProvider =
    providerRow && (fxProviders as readonly string[]).includes(providerRow)
      ? (providerRow as FxProvider)
      : "EXCHANGERATE_API";
  return { provider, customUrl };
}

export function cacheTable(db: DB, rows: RateTable, overwrite = false) {
  if (overwrite) {
    for (const row of rows) {
      db.insert(exchangeRates)
        .values(row)
        .onConflictDoUpdate({
          target: [exchangeRates.date, exchangeRates.fromCurrency, exchangeRates.toCurrency],
          set: { rate: row.rate },
        })
        .run();
    }
    return;
  }
  db.insert(exchangeRates).values(rows).onConflictDoNothing().run();
}
export function cachedRate(db: DB, currency: string, date: string, baseCurrency?: string) {
  const base = baseCurrency ?? getBaseCurrency(db);
  return db
    .select()
    .from(exchangeRates)
    .where(
      and(
        eq(exchangeRates.date, date),
        eq(exchangeRates.fromCurrency, currency),
        eq(exchangeRates.toCurrency, base),
      ),
    )
    .get()?.rate;
}

function parseRateMap(
  payload: unknown,
  date: string,
  baseCurrency: string,
  expectedFormat: "er-api" | "frankfurter" | "fawaz" | "any",
): Record<string, number> {
  if (expectedFormat === "er-api" || expectedFormat === "any") {
    const parsed = liveTableFor(baseCurrency).safeParse(payload);
    if (parsed.success) return { ...parsed.data.rates, [baseCurrency]: 1 };
    if (expectedFormat === "er-api") throw new FxUnavailable(`Invalid ${baseCurrency} exchange rate table`);
  }
  if (expectedFormat === "frankfurter" || expectedFormat === "any") {
    const parsed = historicalTableFor(baseCurrency).safeParse(payload);
    if (parsed.success) {
      if (parsed.data.date > date) throw new FxUnavailable(`Invalid ${baseCurrency} exchange rate table`);
      return { ...parsed.data.rates, [baseCurrency]: 1 };
    }
    if (expectedFormat === "frankfurter") throw new FxUnavailable(`Invalid ${baseCurrency} exchange rate table`);
  }
  if (expectedFormat === "fawaz" || expectedFormat === "any") {
    const parsed = fawazTableFor(baseCurrency).safeParse(payload);
    if (parsed.success) {
      if (parsed.data.date > date) throw new FxUnavailable(`Invalid ${baseCurrency} exchange rate table`);
      const lower = baseCurrency.toLowerCase();
      const rawMap = parsed.data[lower] as Record<string, unknown>;
      const map: Record<string, number> = { [baseCurrency]: 1 };
      for (const [k, v] of Object.entries(rawMap)) {
        const code = k.toUpperCase();
        if (typeof v === "number" && /^[A-Z]{3}$/.test(code) && Number.isFinite(v) && v > 0 && Number.isFinite(1 / v)) {
          map[code] = v;
        }
      }
      if (Object.keys(map).length > 1) return map;
    }
  }
  throw new FxUnavailable(`Invalid ${baseCurrency} exchange rate table`);
}

async function loadTable(db: DB, date: string, dryRun: boolean, overwrite = false) {
  const baseCurrency = getBaseCurrency(db);
  const baseLower = baseCurrency.toLowerCase();
  const historical = date < ledgerDate();
  const { provider, customUrl } = getFxConfig(db);

  if (provider === "MANUAL") {
    throw new FxUnavailable("Online FX feed is disabled (Manual mode). Enter an exchange rate manually.");
  }

  let url: string;
  let format: "er-api" | "frankfurter" | "fawaz" | "any";

  if (provider === "FRANKFURTER") {
    url = historical
      ? `https://api.frankfurter.dev/v1/${date}?base=${baseCurrency}`
      : `https://api.frankfurter.dev/v1/latest?base=${baseCurrency}`;
    format = "frankfurter";
  } else if (provider === "FAWAZ_CDN") {
    url = historical
      ? `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${baseLower}.json`
      : `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${baseLower}.json`;
    format = "fawaz";
  } else if (provider === "CUSTOM") {
    const targetUrl = customUrl.trim();
    if (!targetUrl || !isValidCustomFxUrl(targetUrl)) {
      throw new FxUnavailable("Custom FX feed URL is missing or invalid.");
    }
    url = targetUrl
      .replaceAll("{date}", date)
      .replaceAll("{base}", baseCurrency)
      .replaceAll("{base_lower}", baseLower);
    format = "any";
  } else {
    // Default: EXCHANGERATE_API (open.er-api.com for live / FX_FEED_URL override, Frankfurter for historical)
    const fxFeedOverride = typeof process !== "undefined" && process.env ? process.env.FX_FEED_URL : undefined;
    url = historical
      ? `https://api.frankfurter.dev/v1/${date}?base=${baseCurrency}`
      : fxFeedOverride ?? `https://open.er-api.com/v6/latest/${baseCurrency}`;
    format = historical ? "frankfurter" : "er-api";
  }

  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(8000),
    });
  } catch (cause) {
    throw new FxUnavailable(`${baseCurrency} exchange rate feed is unreachable`, { cause });
  }
  if (!response.ok) throw new FxUnavailable(`${baseCurrency} exchange rate feed returned HTTP ${response.status}`);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new FxUnavailable("Unreadable exchange rate feed", { cause });
  }
  const rateMap = parseRateMap(payload, date, baseCurrency, format);
  const rows = Object.entries(rateMap).map(([fromCurrency, units]) => ({
    date, fromCurrency, toCurrency: baseCurrency, rate: 1 / units,
  }));
  if (!dryRun) cacheTable(db, rows, overwrite);
  return rows;
}

export async function resolveRate(
  db: DB,
  currency: string,
  date: string,
  stage?: StageTable,
  options: { refresh?: boolean } = {},
) {
  const baseCurrency = getBaseCurrency(db);
  if (currency === baseCurrency) return { currency, date, rate: 1, source: "base" };
  const allowRefresh = Boolean(options.refresh && date === ledgerDate() && !stage);
  if (!allowRefresh) {
    const cached = cachedRate(db, currency, date, baseCurrency);
    if (cached !== undefined) return { currency, date, rate: cached, source: "cache" };
  }
  // The base currency identity row marks a complete table. Older caches may contain individual currencies only.
  let rate: number | undefined;
  if (allowRefresh || cachedRate(db, baseCurrency, date, baseCurrency) === undefined) {
    const requests = pending.get(db) ?? new Map<string, ReturnType<typeof loadTable>>();
    pending.set(db, requests);
    const key = `${baseCurrency}/${stage ? "preview/" + date : allowRefresh ? "refresh/" + date : date}`;
    if (!requests.has(key)) {
      requests.set(key, loadTable(db, date, Boolean(stage), allowRefresh).finally(() => requests.delete(key)));
    }
    const rows = await requests.get(key)!;
    stage?.(rows);
    rate = stage ? rows.find(row => row.fromCurrency === currency)?.rate : cachedRate(db, currency, date, baseCurrency);
  }
  if (rate === undefined) throw new NotFound(`No FX quote for ${currency}/${baseCurrency} on ${date}`);
  return { currency, date, rate, source: "live" };
}

// Always stage the single dated table. Only a successful write commits it;
// the synchronous kernel reads the winning quotes under that same transaction.
export async function prepareIntent(db: DB, intent: Intent) {
  const baseCurrency = getBaseCurrency(db);
  const quotes = new Map<string, number>();
  let table: RateTable | undefined;
  if ((intent.type === "OPENING" && intent.kind === "ASSET") || intent.type === "ASSET_REVALUE") return { quotes, table };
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
    requireThat(currency === baseCurrency, `Card spend currency requires a ${baseCurrency} payment account`);
    if (intent.actualBaseAmountMinor === undefined) needed.add(intent.spentCurrency);
  }
  if (intent.fxRate === undefined) needed.add(currency);
  const other =
    intent.type === "TRANSFER"
      ? intent.toAccountId
      : intent.type === "EXPENSE" || intent.type === "EXPENSE_REFUND"
        ? intent.expenseAccountId
        : intent.type === "INCOME"
          ? intent.incomeAccountId
          : undefined;
  if (other) {
    const dest = getAccount(db, other).currency;
    if (dest !== currency && !(intent.type === "TRANSFER" && intent.toFxRate !== undefined)) needed.add(dest);
  }
  await Promise.all([...needed].map(async currency => {
    const { rate } = await resolveRate(db, currency, intent.entryDate, rows => { table = rows; });
    quotes.set(currency, rate);
  }));
  return { quotes, table };
}
