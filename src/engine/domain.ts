import { eq } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, appSettings, fixedAssets } from "../db/schema";

import { DomainError, isValidCurrency, requireThat } from "../shared/money";
export { DomainError, requireThat, integer, exact } from "../shared/money";
export class NotFound extends DomainError {}
export function getBaseCurrency(db: DB): string {
  const saved = db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, "base_currency"))
    .get()?.value?.trim().toUpperCase();
  if (saved && isValidCurrency(saved)) return saved;
  const env = typeof process !== "undefined" && process.env ? process.env.TOPAZ_BASE_CURRENCY?.trim().toUpperCase() : undefined;
  if (env && isValidCurrency(env)) return env;
  return "CNY";
}
export function ledgerDate(now = Date.now()) {
  const env = typeof process !== "undefined" && process.env ? process.env : undefined;
  const offset = env
    ? (env.TOPAZ_TZ_OFFSET_HOURS ?? "0")
    : String(-new Date(now).getTimezoneOffset() / 60);
  const hours = Number(offset);
  requireThat(offset.trim() && Number.isFinite(hours) && Math.abs(hours) <= 14,
    "TOPAZ_TZ_OFFSET_HOURS must be a number between -14 and 14");
  return new Date(now + hours * 3600_000).toISOString().slice(0, 10);
}
export function validDate(date: string) {
  requireThat(/^\d{4}-\d{2}-\d{2}$/.test(date), "Expected YYYY-MM-DD");
  const time = Date.parse(date + "T00:00:00Z");
  requireThat(Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date, "Invalid calendar date");
  return date;
}
export function monthNumber(month: string) {
  validDate(month + "-01");
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
}
export function monthText(n: number) {
  return String(Math.floor(n / 12)).padStart(4, "0") + "-" + String(n % 12 + 1).padStart(2, "0");
}
export function monthEnd(month: string) {
  const d = new Date(validDate(month + "-01") + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
}
export function getAccount(db: DB, id: string) {
  const account = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!account) throw new NotFound(`Account ${id} does not exist`);
  return account;
}
export function getAsset(db: DB, id: string) {
  const asset = db.select().from(fixedAssets).where(eq(fixedAssets.id, id)).get();
  if (!asset) throw new NotFound(`Asset ${id} does not exist`);
  return asset;
}
