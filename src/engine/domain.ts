import { eq } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, fixedAssets } from "../db/schema";

import { DomainError, requireThat } from "../shared/money";
export { DomainError, requireThat, integer, exact } from "../shared/money";
export class NotFound extends DomainError {}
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
