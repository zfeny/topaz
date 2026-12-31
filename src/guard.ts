import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { timingSafeMatch } from "./auth";
import type { DB } from "./db";
import { getAccount, getAsset, getBaseCurrency, integer, requireThat } from "./engine/domain";
import { cachedRate, cacheTable, prepareIntent } from "./engine/fx";
import { postIntent, type Intent } from "./engine/intents";
import { balance, origBalance } from "./engine/ledger";
import { intentSchema } from "./inputs";
import { convert } from "./shared/money";

const DEFAULT_CONFIRM_THRESHOLD_MINOR = 100_000;
const STRUCTURAL_INTENTS = new Set<Intent["type"]>(["OPENING", "ASSET_DISPOSE", "ASSET_REVALUE", "INVEST_REVALUE"]);

export function confirmThresholdMinor(): number {
  const raw = process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR?.trim();
  if (raw === undefined) return DEFAULT_CONFIRM_THRESHOLD_MINOR;
  requireThat(/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)), "TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR must be a non-negative integer");
  return Number(raw);
}

function estimateBaseMinor(db: DB, intent: Intent, quotes: Map<string, number>, baseCurrency: string): number {
  if (intent.type === "OPENING" && intent.kind === "ASSET") return intent.asset.purchasePriceMinor;
  if (intent.type === "ASSET_REVALUE") {
    const asset = getAsset(db, intent.assetId);
    const currentBook = integer(balance(db, asset.origAccountId, intent.entryDate) + balance(db, asset.deprAccountId, intent.entryDate));
    return Math.abs(integer(intent.targetMarketValueMinor - currentBook));
  }
  const primaryId =
    "paymentAccountId" in intent
      ? intent.paymentAccountId
      : "receiptAccountId" in intent
        ? intent.receiptAccountId
        : intent.type === "TRANSFER"
          ? intent.fromAccountId
          : intent.accountId;
  const acct = getAccount(db, primaryId);
  const toBase = (amount: number, currency: string, override?: number, markupBps = 0) => {
    if (currency === baseCurrency) return Math.abs(convert(amount, currency, override ?? 1, true, 0, baseCurrency));
    const rate = override ?? quotes.get(currency);
    requireThat(rate !== undefined && Number.isFinite(rate) && rate > 0, `Missing or invalid ${currency}/${baseCurrency} rate for ${intent.entryDate}`);
    return Math.abs(convert(amount, currency, rate, true, markupBps, baseCurrency));
  };
  if (intent.type === "EXPENSE" || intent.type === "ASSET_BUY") {
    if (intent.spentCurrency !== undefined) {
      if (intent.spentCurrency === baseCurrency) return Math.abs(intent.spentAmountMinor!);
      if (intent.actualBaseAmountMinor !== undefined) return Math.abs(intent.actualBaseAmountMinor);
      return toBase(intent.spentAmountMinor!, intent.spentCurrency, undefined, acct.fxMarkupBps);
    }
    return toBase(intent.amountMinor!, acct.currency, intent.fxRate);
  }
  if (intent.type === "ASSET_DISPOSE") return toBase(intent.proceedsMinor, acct.currency, intent.fxRate);
  if (intent.type === "INVEST_REVALUE") {
    const target = toBase(intent.targetMarketValueMinor, acct.currency, intent.fxRate);
    return Math.abs(integer(target - balance(db, acct.id, intent.entryDate)));
  }
  return toBase(Math.abs(intent.amountMinor), acct.currency, intent.fxRate);
}

export const guardedIntent = z.strictObject({
  intent: intentSchema,
  dryRun: z.boolean().optional(),
  confirm: z.boolean().optional(),
  confirmToken: z.string().min(1).max(256).optional(),
});

// The signing key and replay set have the same lifetime. Reopening the DB
// invalidates all outstanding tokens; previews never reserve or persist a nonce.
const approvals = new WeakMap<DB, { key: Buffer; spent: Map<string, number> }>();
const APPROVAL_TTL_MS = 5 * 60_000;
function approval(db: DB, binding: unknown) {
  let state = approvals.get(db);
  if (!state) {
    state = { key: randomBytes(32), spent: new Map() };
    approvals.set(db, state);
  }
  const { key, spent } = state;
  const now = Math.floor(performance.now());
  const sign = (prefix: string) => createHmac("sha256", key)
    .update(JSON.stringify([prefix, binding])).digest("base64url");
  return {
    issue() {
      const prefix = `${now + APPROVAL_TTL_MS}.${randomBytes(16).toString("hex")}`;
      return prefix + "." + sign(prefix);
    },
    valid(token: string) {
      const match = /^(\d+)\.([a-f0-9]{32})\.([a-zA-Z0-9_-]{43})$/.exec(token);
      return match && Number(match[1]) > now && !spent.has(token) &&
        timingSafeMatch(match[3], sign(match[1] + "." + match[2]));
    },
    consume(token: string) {
      for (const [id, expiry] of spent) if (expiry <= now) spent.delete(id);
      spent.set(token, Number(token.split(".")[0]));
    },
  };
}

function confirmationReason(intent: Intent, amount: number, threshold: number) {
  if (STRUCTURAL_INTENTS.has(intent.type)) return "structural_intent";
  if (threshold === 0) return null;
  if (amount >= threshold) return "amount_threshold";
  // A caller-supplied rate or card actual is not independent evidence that
  // a foreign transaction is small.
  if (("fxRate" in intent && intent.fxRate !== undefined) ||
      (intent.type === "TRANSFER" && intent.toFxRate !== undefined) ||
      ("actualBaseAmountMinor" in intent && intent.actualBaseAmountMinor !== undefined)) return "manual_fx";
  return null;
}

export async function postGuarded(db: DB, input: unknown, thresholdMinor: number) {
  requireThat(integer(thresholdMinor) >= 0, "Invalid confirmation threshold");
  const { intent, dryRun = false, confirm = false, confirmToken } = guardedIntent.parse(input);
  // Fetch outside the transaction. A preview or block must not even populate the FX cache.
  const { quotes, table } = await prepareIntent(db, intent);
  let consume: (() => void) | undefined;
  const result = db.transaction(tx => {
    const baseCurrency = getBaseCurrency(tx);
    // Bind both legs, including quotes cached while the feed was in flight.
    for (const [currency, rate] of quotes) {
      if (currency !== baseCurrency) quotes.set(currency, cachedRate(tx, currency, intent.entryDate, baseCurrency) ?? rate);
    }
    const estimatedBaseMinor = estimateBaseMinor(tx, intent, quotes, baseCurrency);
    const reason = confirmationReason(intent, estimatedBaseMinor, thresholdMinor);
    // Never downgrade an attempted confirmation to an ordinary small post.
    const requiresConfirm = reason !== null || (!dryRun && (confirm || confirmToken !== undefined));
    if (dryRun || requiresConfirm) {
      const basis = intent.type === "INVEST_REVALUE"
        ? [balance(tx, intent.accountId, intent.entryDate), origBalance(tx, intent.accountId, intent.entryDate)]
        : intent.type === "ASSET_REVALUE"
          ? (() => {
              const a = getAsset(tx, intent.assetId);
              return [balance(tx, a.origAccountId, intent.entryDate), balance(tx, a.deprAccountId, intent.entryDate)];
            })()
          : intent.type === "ASSET_DISPOSE" ? getAsset(tx, intent.assetId) : null;
      // Strict parsing gives intent fields schema order; quote resolution order is asynchronous.
      const rates = [...quotes].sort(([a], [b]) => a.localeCompare(b));
      const ticket = approval(db, { intent, thresholdMinor, estimatedBaseMinor, rates, basis });
      if (dryRun || !confirm || !confirmToken || !ticket.valid(confirmToken)) {
        const invalid = !dryRun && (confirmToken !== undefined || reason === null);
        return {
          posted: false as const, dryRun, requiresConfirm,
          reason: invalid ? "invalid_confirmation" : reason,
          thresholdMinor, estimatedBaseMinor,
          intentType: intent.type, entryDate: intent.entryDate, description: intent.description,
          ...(requiresConfirm && !invalid && { confirmToken: ticket.issue() }),
          ...(!dryRun && { message: invalid
            ? "Invalid, expired or used confirmation. Check the ledger and preview again."
            : "Verify details with the user and resubmit the identical intent with confirm=true and confirmToken." }),
        };
      }
      consume = () => ticket.consume(confirmToken);
    }
    if (table) cacheTable(tx, table);
    return { posted: true as const, entry: postIntent(tx, intent) };
  });
  // Bun SQLite commits synchronously. No await between checking and consuming;
  // a failed transaction leaves the approval usable.
  consume?.();
  return result;
}
