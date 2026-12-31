import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "../db";
import { accounts, journalEntries, postings, type Account } from "../db/schema";
import { convert } from "../shared/money";
import { exact, getBaseCurrency, integer } from "./domain";

const RELIEVABLE_INTENTS = new Set(["EXPENSE", "EXPENSE_REFUND", "INCOME", "TRANSFER", "ASSET_BUY"]);
const EXCLUDED_SUBTYPES = new Set<Account["subtype"]>(["FIXED_ORIG", "FIXED_DEPR"]);

export function isReconcilableForeignAccount(
  acct: Pick<Account, "currency" | "rootType" | "subtype">,
  baseCurrency = "CNY",
): boolean {
  return (
    acct.currency !== baseCurrency &&
    (acct.rootType === "ASSET" || acct.rootType === "LIABILITY") &&
    !EXCLUDED_SUBTYPES.has(acct.subtype)
  );
}

function ensureFxPnlAccount(tx: DB, baseCurrency: string) {
  tx.insert(accounts)
    .values({
      id: "fx-pnl",
      name: "FX Gain/Loss",
      rootType: "EQUITY",
      subtype: "UNREALIZED_PNL",
      currency: baseCurrency,
      includeInLiquid: false,
    })
    .onConflictDoNothing({ target: accounts.id })
    .run();
}

export function computeRelievedBase(
  currency: string,
  fxRate: number,
  origAmount: number,
  spotBase: number,
  curOrig: number,
  curBase: number,
  baseCurrency = "CNY",
): number {
  if (origAmount < 0 && curOrig > 0 && curBase > 0) {
    const outOrig = -origAmount;
    const relievedOrig = Math.min(outOrig, curOrig);
    const relievedBase =
      relievedOrig === curOrig
        ? curBase
        : exact((BigInt(curBase) * BigInt(relievedOrig) + BigInt(curOrig) / 2n) / BigInt(curOrig));
    const overdraftOrig = outOrig - relievedOrig;
    const overdraftBase = overdraftOrig > 0 ? convert(overdraftOrig, currency, fxRate, true, 0, baseCurrency) : 0;
    const walletBaseReduction = exact(BigInt(relievedBase) + BigInt(overdraftBase));
    return walletBaseReduction > 0 ? -walletBaseReduction : spotBase;
  }
  if (origAmount > 0 && curOrig < 0 && curBase < 0) {
    const inOrig = origAmount;
    const debtOrig = -curOrig;
    const debtBase = -curBase;
    const relievedOrig = Math.min(inOrig, debtOrig);
    const relievedBase =
      relievedOrig === debtOrig
        ? debtBase
        : exact((BigInt(debtBase) * BigInt(relievedOrig) + BigInt(debtOrig) / 2n) / BigInt(debtOrig));
    const excessOrig = inOrig - relievedOrig;
    const excessBase = excessOrig > 0 ? convert(excessOrig, currency, fxRate, true, 0, baseCurrency) : 0;
    const walletBaseAddition = exact(BigInt(relievedBase) + BigInt(excessBase));
    return walletBaseAddition > 0 ? walletBaseAddition : spotBase;
  }
  return spotBase;
}

type AccountPostingRow = {
  postingId: string;
  entryId: string;
  entryDate: string;
  intentType: string;
  rowid: number;
  origAmount: number;
  baseAmount: number;
  origCurrency: string;
  fxRate: number;
};

/**
 * Recompute weighted-average CNY carrying-cost relief and realized FX gain/loss (`fx-pnl`)
 * across the chronological history of each touched foreign-currency account.
 *
 * Guarantees that historical edits, deletions, or backdated inserts on foreign-currency
 * wallets never leave phantom CNY residuals or stale `fx-pnl` postings.
 */
export function reconcileForeignFx(tx: DB, accountIds: Iterable<string>) {
  const uniqueIds = [...new Set(accountIds)].filter(Boolean);
  if (uniqueIds.length === 0) return;

  const baseCurrency = getBaseCurrency(tx);
  const accts = tx.select().from(accounts).where(inArray(accounts.id, uniqueIds)).all();
  const targets = accts.filter((a) => isReconcilableForeignAccount(a, baseCurrency));
  if (targets.length === 0) return;

  for (const acct of targets) {
    reconcileSingleForeignAccount(tx, acct, baseCurrency);
  }
}

function reconcileSingleForeignAccount(tx: DB, acct: Account, baseCurrency: string) {
  const rows: AccountPostingRow[] = tx
    .select({
      postingId: postings.id,
      entryId: journalEntries.id,
      entryDate: journalEntries.entryDate,
      intentType: journalEntries.intentType,
      rowid: sql<number>`journal_entries.rowid`,
      origAmount: postings.origAmount,
      baseAmount: postings.baseAmount,
      origCurrency: postings.origCurrency,
      fxRate: postings.fxRate,
    })
    .from(postings)
    .innerJoin(journalEntries, eq(postings.entryId, journalEntries.id))
    .where(eq(postings.accountId, acct.id))
    .orderBy(asc(journalEntries.entryDate), asc(sql`journal_entries.rowid`))
    .all();

  if (rows.length === 0) return;

  // Group by calendar date so same-day openings and inflows precede same-day outflows
  // even after an opening/inflow entry is edited (which increments its SQLite rowid).
  const byDate: AccountPostingRow[][] = [];
  for (const row of rows) {
    const last = byDate[byDate.length - 1];
    if (last && last[0].entryDate === row.entryDate) last.push(row);
    else byDate.push([row]);
  }

  let curOrig = 0;
  let curBase = 0;

  for (const dayRows of byDate) {
    const openings = dayRows.filter((r) => r.intentType === "OPENING");
    const revals = dayRows.filter((r) => r.intentType === "INVEST_REVALUE");
    const middle = dayRows.filter((r) => r.intentType !== "OPENING" && r.intentType !== "INVEST_REVALUE");

    for (const r of openings) {
      curOrig = exact(BigInt(curOrig) + BigInt(integer(r.origAmount)));
      curBase = exact(BigInt(curBase) + BigInt(integer(r.baseAmount)));
    }

    // Determine natural same-day building direction so inflows/debt-additions apply before
    // same-day outflows/repayments regardless of edit-induced rowid changes.
    const buildingSign = curOrig > 0 ? 1 : curOrig < 0 ? -1 : acct.rootType === "LIABILITY" ? -1 : 1;
    const building = middle.filter((r) => Math.sign(r.origAmount) === buildingSign || r.origAmount === 0);
    const reducing = middle.filter((r) => Math.sign(r.origAmount) === -buildingSign);

    for (const r of [...building, ...reducing]) {
      if (!RELIEVABLE_INTENTS.has(r.intentType) || r.origAmount === 0) {
        curOrig = exact(BigInt(curOrig) + BigInt(integer(r.origAmount)));
        curBase = exact(BigInt(curBase) + BigInt(integer(r.baseAmount)));
        continue;
      }

      const entryPostings = tx
        .select({
          id: postings.id,
          accountId: postings.accountId,
          origCurrency: postings.origCurrency,
          fxRate: postings.fxRate,
          origAmount: postings.origAmount,
          baseAmount: postings.baseAmount,
          rootType: accounts.rootType,
          subtype: accounts.subtype,
        })
        .from(postings)
        .innerJoin(accounts, eq(postings.accountId, accounts.id))
        .where(eq(postings.entryId, r.entryId))
        .all();

      const otherNonFx = entryPostings.filter((p) => p.id !== r.postingId && p.accountId !== "fx-pnl");
      const otherForeignFund = otherNonFx.find((p) =>
        isReconcilableForeignAccount({
          currency: p.origCurrency,
          rootType: p.rootType,
          subtype: p.subtype,
        }, baseCurrency),
      );

      let spotBase: number;
      if (!otherForeignFund) {
        // Exact spot base amount equals the negation of all non-fx-pnl counterpart legs.
        const otherSum = otherNonFx.reduce((acc, p) => acc + BigInt(integer(p.baseAmount)), 0n);
        spotBase = exact(-otherSum);
      } else if (r.origAmount < 0) {
        // Foreign-to-foreign transfer source leg: spot value from its own locked rate.
        spotBase = -convert(-r.origAmount, r.origCurrency, r.fxRate, true, 0, baseCurrency);
      } else {
        // Foreign-to-foreign transfer destination leg: spot value mirrors source leg spot value.
        spotBase = convert(-otherForeignFund.origAmount, otherForeignFund.origCurrency, otherForeignFund.fxRate, true, 0, baseCurrency);
      }

      const newBase = computeRelievedBase(acct.currency, r.fxRate, r.origAmount, spotBase, curOrig, curBase, baseCurrency);

      if (newBase !== r.baseAmount) {
        tx.update(postings).set({ baseAmount: newBase }).where(eq(postings.id, r.postingId)).run();
      }

      const nonFxSum =
        BigInt(newBase) + otherNonFx.reduce((acc, p) => acc + BigInt(integer(p.baseAmount)), 0n);
      const neededFxPnl = exact(-nonFxSum);
      const existingFx = entryPostings.find((p) => p.accountId === "fx-pnl");

      if (neededFxPnl === 0) {
        if (existingFx) {
          tx.delete(postings).where(and(eq(postings.id, existingFx.id), eq(postings.accountId, "fx-pnl"))).run();
        }
      } else {
        ensureFxPnlAccount(tx, baseCurrency);
        if (existingFx) {
          if (existingFx.baseAmount !== neededFxPnl || existingFx.origAmount !== neededFxPnl) {
            tx.update(postings)
              .set({ baseAmount: neededFxPnl, origAmount: neededFxPnl })
              .where(eq(postings.id, existingFx.id))
              .run();
          }
        } else {
          tx.insert(postings)
            .values({
              entryId: r.entryId,
              accountId: "fx-pnl",
              origCurrency: baseCurrency,
              fxRate: 1,
              origAmount: neededFxPnl,
              baseAmount: neededFxPnl,
            })
            .run();
        }
      }

      curOrig = exact(BigInt(curOrig) + BigInt(integer(r.origAmount)));
      curBase = exact(BigInt(curBase) + BigInt(integer(newBase)));
    }

    for (const r of revals) {
      curOrig = exact(BigInt(curOrig) + BigInt(integer(r.origAmount)));
      curBase = exact(BigInt(curBase) + BigInt(integer(r.baseAmount)));
    }
  }
}
