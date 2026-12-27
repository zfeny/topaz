import { resolveRate } from "../src/engine/fx";
import { Database } from "bun:sqlite";
import { eq } from "drizzle-orm";
import { openDatabase } from "../src/db";
import { accounts, postings } from "../src/db/schema";
import { postIntent } from "../src/engine/intents";
import { convert, fraction, requireThat } from "../src/shared/money";
import { seed } from "../src/engine/seed";

interface EzAccount {
  account_id: string;
  category: number;
  type: number;
  name: string;
  currency: string;
  balance: number;
  hidden: number;
}

interface EzCategory {
  category_id: string;
  type: number;
  parent_category_id: string;
  name: string;
}

interface EzTx {
  transaction_id: string;
  type: number;
  category_id: string;
  account_id: string;
  transaction_time: number;
  timezone_utc_offset: number;
  amount: number;
  related_id: string;
  related_account_id: string;
  related_account_amount: number;
  comment: string;
}

function mapAccountSubtype(category: number): {
  rootType: "ASSET" | "LIABILITY";
  subtype: "CASH" | "CHECKING" | "SAVING" | "CREDIT" | "RECEIVABLE" | "INVESTMENT";
  includeInLiquid: boolean;
} {
  switch (category) {
    case 1:
      return { rootType: "ASSET", subtype: "CASH", includeInLiquid: true };
    case 2:
      return { rootType: "ASSET", subtype: "CHECKING", includeInLiquid: true };
    case 3:
      return { rootType: "LIABILITY", subtype: "CREDIT", includeInLiquid: true };
    case 4:
    case 8:
      return { rootType: "ASSET", subtype: "SAVING", includeInLiquid: true };
    case 6:
      return { rootType: "ASSET", subtype: "RECEIVABLE", includeInLiquid: false };
    case 7:
      return { rootType: "ASSET", subtype: "INVESTMENT", includeInLiquid: false };
    default:
      throw new Error(`Unsupported ezBookkeeping account category: ${category}`);
  }
}

function formatLocalDate(ms: number, utcOffsetMinutes: number): string {
  const shifted = new Date(ms + utcOffsetMinutes * 60_000);
  return shifted.toISOString().slice(0, 10);
}

function impliedRate(baseMinor: number, foreignMinor: number, currency: string) {
  requireThat(baseMinor > 0 && foreignMinor > 0, "Transfer amounts must be positive after CNY rounding");
  return (baseMinor / 100) / (foreignMinor / 10 ** fraction(currency));
}

async function main() {
  const args = process.argv.slice(2);
  const srcIdx = args.indexOf("--source");
  const dstIdx = args.indexOf("--target");
  if (srcIdx === -1 || dstIdx === -1) {
    throw new Error("Usage: bun run scripts/migrate-ezbk.ts --source <ezbk.db> --target <topaz.sqlite>");
  }
  const srcPath = args[srcIdx + 1];
  const dstPath = args[dstIdx + 1];

  const src = new Database(srcPath, { readonly: true });
  const dst = openDatabase(dstPath);
  seed(dst);

  const ezAccounts = src
    .query<EzAccount, []>(
      "SELECT CAST(account_id AS TEXT) AS account_id, category, type, name, currency, balance, hidden FROM account WHERE deleted=0 AND currency != '---' ORDER BY display_order",
    )
    .all();
  const ezCategories = src
    .query<EzCategory, []>(
      "SELECT CAST(category_id AS TEXT) AS category_id, type, CAST(parent_category_id AS TEXT) AS parent_category_id, name FROM transaction_category WHERE deleted=0 ORDER BY type, display_order",
    )
    .all();
  const ezTxs = src
    .query<EzTx, []>(
      "SELECT CAST(transaction_id AS TEXT) AS transaction_id, type, CAST(category_id AS TEXT) AS category_id, CAST(account_id AS TEXT) AS account_id, transaction_time, timezone_utc_offset, amount, CAST(related_id AS TEXT) AS related_id, CAST(related_account_id AS TEXT) AS related_account_id, related_account_amount, comment FROM `transaction` WHERE deleted=0 ORDER BY transaction_time ASC, transaction_id ASC",
    )
    .all();

  console.log(`Loaded ${ezAccounts.length} accounts, ${ezCategories.length} categories, ${ezTxs.length} transactions.`);

  for (const a of ezAccounts) {
    const id = `ezbk-acc-${a.account_id}`;
    const mapped = mapAccountSubtype(a.category);
    dst
      .insert(accounts)
      .values({
        id,
        name: a.name,
        rootType: mapped.rootType,
        subtype: mapped.subtype,
        currency: a.currency,
        includeInLiquid: mapped.includeInLiquid,
        isArchived: false,
      })
      .onConflictDoNothing()
      .run();
  }

  for (const c of ezCategories) {
    if (c.type === 3) continue;
    const id = `ezbk-cat-${c.category_id}`;
    const isIncome = c.type === 1;
    dst
      .insert(accounts)
      .values({
        id,
        name: c.name,
        rootType: isIncome ? "INCOME" : "EXPENSE",
        subtype: isIncome ? "OPERATING_INCOME" : "OPERATING_EXPENSE",
        currency: "CNY",
        includeInLiquid: false,
        isArchived: false,
      })
      .onConflictDoNothing()
      .run();
  }

  const acctMap = new Map(ezAccounts.map((a) => [a.account_id, a]));
  let imported = 0;

  for (const t of ezTxs) {
    const date = formatLocalDate(t.transaction_time, t.timezone_utc_offset);
    const desc = t.comment?.trim() || `Migrated #${t.transaction_id}`;
    const acct = acctMap.get(t.account_id);
    if (!acct) throw new Error(`Missing account ${t.account_id} for tx ${t.transaction_id}`);
    const acctId = `ezbk-acc-${t.account_id}`;
    const toAcct = t.type === 4 ? acctMap.get(t.related_account_id) : undefined;
    const fxRate = toAcct?.currency === "CNY" && acct.currency !== "CNY" && t.related_account_amount > 0
      ? impliedRate(t.related_account_amount, t.amount, acct.currency)
      : (await resolveRate(dst, acct.currency, date)).rate;

    if (t.type === 1) {
      const amountMinor = acct.category === 3 ? -t.amount : t.amount;
      if (amountMinor === 0) continue;
      postIntent(dst, {
        type: "OPENING",
        kind: "ACCOUNT",
        entryDate: date,
        description: desc,
        accountId: acctId,
        amountMinor,
        fxRate,
      });
      imported++;
    } else if (t.type === 2) {
      const catId = `ezbk-cat-${t.category_id}`;
      postIntent(dst, {
        type: "INCOME",
        entryDate: date,
        description: desc,
        receiptAccountId: acctId,
        incomeAccountId: catId,
        amountMinor: t.amount,
        fxRate,
      });
      imported++;
    } else if (t.type === 3) {
      const catId = `ezbk-cat-${t.category_id}`;
      postIntent(dst, {
        type: "EXPENSE",
        entryDate: date,
        description: desc,
        paymentAccountId: acctId,
        expenseAccountId: catId,
        amountMinor: t.amount,
        fxRate,
      });
      imported++;
    } else if (t.type === 4) {
      if (!toAcct) throw new Error(`Missing related account ${t.related_account_id} for tx ${t.transaction_id}`);
      const toAcctId = `ezbk-acc-${t.related_account_id}`;
      let toFxRate: number | undefined;
      if (toAcct.currency !== "CNY") {
        if (toAcct.currency === acct.currency) {
          toFxRate = fxRate;
        } else if (t.related_account_amount > 0) {
          const baseMinor = convert(t.amount, acct.currency, fxRate, true);
          toFxRate = impliedRate(baseMinor, t.related_account_amount, toAcct.currency);
        } else {
          toFxRate = (await resolveRate(dst, toAcct.currency, date)).rate;
        }
      }
      postIntent(dst, {
        type: "TRANSFER",
        entryDate: date,
        description: desc,
        fromAccountId: acctId,
        toAccountId: toAcctId,
        amountMinor: t.amount,
        fxRate,
        toFxRate,
      });
      imported++;
    } else if (t.type === 5) {
      continue;
    }
  }

  // Restore hidden accounts as archived
  for (const a of ezAccounts) {
    if (a.hidden === 1) {
      dst.update(accounts).set({ isArchived: true }).where(eq(accounts.id, `ezbk-acc-${a.account_id}`)).run();
    }
  }

  console.log(`Imported ${imported} journal entries.`);

  let mismatches = 0;
  for (const a of ezAccounts) {
    const id = `ezbk-acc-${a.account_id}`;
    const rows = dst.select({ origAmount: postings.origAmount }).from(postings).where(eq(postings.accountId, id)).all();
    const topazOrigSum = rows.reduce((s, r) => s + r.origAmount, 0);
    if (topazOrigSum !== a.balance) {
      console.error(`MISMATCH ${a.name} (${a.currency}): ezbk=${a.balance}, topaz=${topazOrigSum}`);
      mismatches++;
    }
  }
  if (mismatches > 0) {
    throw new Error(`Migration failed balance verification with ${mismatches} mismatches!`);
  }
  console.log(`All ${ezAccounts.length} account balances verified 100% exact (0 cent mismatch).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
