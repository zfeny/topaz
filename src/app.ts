import { version } from "../package.json";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serveStatic } from "hono/bun";
import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { signSession, timingSafeMatch, verifySession } from "./auth";
import type { DB } from "./db";
import { accounts, cardTemplates, cashflowTypes, intentTypes, journalEntries, methods, postings, rootTypes, subtypes } from "./db/schema";
import { processDepreciation } from "./engine/depreciation";
import { DomainError, getAccount, NotFound, requireThat } from "./engine/domain";
import { postIntent, setEntryBudgetExclusion, settleEntry, type Intent } from "./engine/intents";
import { deleteJournalEntry, replaceJournalEntry } from "./engine/ledger";
import { getAccrualReport, getBalanceSheet, getCashflowReport, getPeriodReport } from "./engine/reports";
import { liquidTypes, roots, seedDefaultAccounts } from "./engine/seed";

import { cacheTable, FxUnavailable, prepareIntent, resolveRate } from "./engine/fx";
import { isValidCurrency } from "./shared/money";
import { intentSchema, date, month, id, name, disposal, range, entryFilters, entryLimit, entryOffset } from "./inputs";
import { listAccounts, listEntries, listAssets, bootstrap, exportLedger, restoreLedger, getUserSettings, updateUserSettings, getSessionEpoch, bumpSessionEpoch } from "./queries";
import { confirmThresholdMinor, postGuarded } from "./guard";
import { handleMcp } from "./mcp";

const queryInteger = z.string().regex(/^\d+$/).transform(Number);
const entriesQuery = z.strictObject({
  ...entryFilters,
  limit: queryInteger.pipe(entryLimit).optional(),
  offset: queryInteger.pipe(entryOffset).optional(),
});
const reversal = z.strictObject({ reverseDisposal: z.enum(["true", "false"]).optional() });
const backupSnapshotSchema = z.object({
  exportedAt: z.string().optional(),
  baseCurrency: z.literal("CNY").optional(),
  accounts: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    parentId: z.string().nullable().optional(),
    rootType: z.enum(rootTypes),
    subtype: z.enum(subtypes),
    currency: z.string().regex(/^[A-Z]{3}$/),
    cardTemplate: z.enum(cardTemplates).optional(),
    fxMarkupBps: z.int().nonnegative().optional(),
    walletGroup: z.string().nullable().optional(),
    includeInLiquid: z.boolean(),
    isArchived: z.boolean().optional(),
    createdAt: z.string().optional(),
  })),
  entries: z.array(z.object({
    id: z.string().min(1),
    entryDate: date,
    description: z.string(),
    intentType: z.enum(intentTypes),
    cashflowType: z.enum(cashflowTypes),
    settlementStatus: z.enum(["SETTLED", "ESTIMATED"]).optional(),
    spentCurrency: z.string().nullable().optional(),
    spentAmountMinor: z.int().nullable().optional(),
    excludeFromBudget: z.boolean().optional(),
    sourceIntentJson: z.string(),
    tags: z.string().optional(),
    createdAt: z.string().optional(),
  })),
  postings: z.array(z.object({
    id: z.string().min(1),
    entryId: z.string().min(1),
    accountId: z.string().min(1),
    origCurrency: z.string().regex(/^[A-Z]{3}$/),
    origAmount: z.int(),
    fxRate: z.number().positive(),
    baseAmount: z.int(),
  })),
  assets: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    origAccountId: z.string().min(1),
    deprAccountId: z.string().min(1),
    purchaseDate: date,
    purchasePriceMinor: z.int().positive(),
    salvageValueMinor: z.int().nonnegative(),
    usefulLifeMonths: z.int().positive(),
    deprMethod: z.enum(methods),
    status: z.enum(["ACTIVE", "IDLE", "DISPOSED"]),
    disposedDate: date.nullable().optional(),
    disposedProceedsMinor: z.int().nullable().optional(),
    lastDeprMonth: month.nullable().optional(),
    createdAt: z.string().optional(),
    preDisposalMonth: month.nullable().optional(),
    preDisposalStatus: z.enum(["ACTIVE", "IDLE"]).nullable().optional(),
  })),
  fxRates: z.array(z.object({
    date,
    fromCurrency: z.string().regex(/^[A-Z]{3}$/),
    toCurrency: z.string().regex(/^[A-Z]{3}$/),
    rate: z.number().positive(),
  })),
  settings: z.object({
    monthlyBudgetMinor: z.int().nonnegative().optional(),
    defaultPaymentAccountId: z.string().optional(),
    defaultDepreciationMethod: z.enum(methods).optional(),
  }).optional(),
});
async function body(c: Context) {
  requireThat(c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() === "application/json", "Expected application/json");
  try { return await c.req.json(); }
  catch (error) {
    if (error instanceof SyntaxError) throw new DomainError("Invalid JSON body");
    throw error;
  }
}
export function createApp(db: DB, options: { authToken?: string } = {}) {
  const thresholdMinor = confirmThresholdMinor();
  const app = new Hono();
  const authToken = options.authToken?.trim() || undefined;
  const loginFailures = new Map<string, number[]>();
  const LOGIN_WINDOW_MS = 60_000;
  const LOGIN_MAX_FAILURES = 10;
  const clientKey = (c: Context) =>
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    c.req.header("x-real-ip")?.trim() ||
    "local";
  const isHttps = (c: Context) =>
    c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  const isAuthorized = (c: Context) => {
    if (!authToken) return true;
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      return timingSafeMatch(authHeader.slice(7).trim(), authToken);
    }
    return verifySession(getCookie(c, "topaz_session"), authToken, getSessionEpoch(db));
  };
  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: "Invalid input", issues: err.issues }, 400);
    if (err instanceof FxUnavailable) return c.json({ error: err.message }, 503);
    if (err instanceof DomainError) return c.json({ error: err.message }, err instanceof NotFound ? 404 : 400);
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
  app.get("/healthz", c => c.json({ ok: true, version }));
  app.get("/api/auth/status", c => c.json({ authEnabled: Boolean(authToken), authenticated: isAuthorized(c) }));
  app.post("/api/auth/login", async c => {
    if (!authToken) return c.json({ ok: true });
    const key = clientKey(c);
    const now = Date.now();
    const recent = (loginFailures.get(key) ?? []).filter(ts => now - ts < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX_FAILURES) {
      c.header("Retry-After", String(Math.ceil((LOGIN_WINDOW_MS - (now - recent[0])) / 1000)));
      return c.json({ error: "Too many failed login attempts. Try again later." }, 429);
    }
    const { token } = z.strictObject({ token: z.string().min(1) }).parse(await body(c));
    if (!timingSafeMatch(token, authToken)) {
      recent.push(now);
      loginFailures.set(key, recent);
      return c.json({ error: "Invalid access token" }, 401);
    }
    loginFailures.delete(key);
    setCookie(c, "topaz_session", signSession(authToken, getSessionEpoch(db)), {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: 30 * 24 * 3600,
      secure: isHttps(c),
    });
    return c.json({ ok: true });
  });
  app.post("/api/auth/logout", c => {
    if (authToken && isAuthorized(c)) bumpSessionEpoch(db);
    deleteCookie(c, "topaz_session", { path: "/" });
    return c.json({ ok: true });
  });
  app.use("/api/*", async (c, next) => {
    if (c.req.path.startsWith("/api/auth/") || isAuthorized(c)) return next();
    return c.json({ error: "Authentication required" }, 401);
  });
  app.use("/mcp", async (c, next) => {
    if (isAuthorized(c)) return next();
    return c.json({ error: "Authentication required" }, 401);
  });
  app.get("/api/health", c => c.json({ ok: true, version }));
  app.get("/api/bootstrap", c => {
    const input = z.strictObject({ month, asOfDate: date }).parse(c.req.query());
    return c.json(bootstrap(db, input.month, input.asOfDate));
  });
  app.get("/api/accounts", c => c.json(listAccounts(db)));
  app.post("/api/accounts", async c => {
    const currencyCode = z.string().regex(/^[A-Z]{3}$/).refine(isValidCurrency, "Invalid ISO-4217 currency code");
    const common = { name, subtype: z.enum(subtypes), parentId: id.optional(), includeInLiquid: z.boolean().optional() };
    const input = z.union([
      z.strictObject({ ...common, cardTemplate: z.literal("SINGLE").optional(), currency: currencyCode }),
      z.strictObject({ ...common, cardTemplate: z.literal("GLOBAL_CNY"), currency: z.literal("CNY").default("CNY"),
        fxMarkupBps: z.int().nonnegative().default(0) }),
      z.strictObject({ ...common, cardTemplate: z.literal("MULTI_POCKET"), currencies: z.array(currencyCode).nonempty(),
        walletGroup: z.string().trim().min(1) }),
    ]).parse(await body(c));
    const rootType = roots[input.subtype];
    requireThat([...liquidTypes, "INVESTMENT", "RECEIVABLE", "OPERATING_EXPENSE", "OPERATING_INCOME"].includes(input.subtype),
      "System and fixed-asset accounts are managed by the ledger");
    if (input.parentId) {
      const parent = getAccount(db, input.parentId);
      requireThat(parent.rootType === rootType && !parent.isArchived && !["FIXED_ORIG", "FIXED_DEPR"].includes(parent.subtype), "Invalid parent account");
    }
    const liquid = liquidTypes.includes(input.subtype);
    requireThat(liquid || !input.includeInLiquid, "Only cash, bank and credit accounts can be liquid");
    const fields = { rootType, includeInLiquid: input.includeInLiquid ?? liquid };
    if (input.cardTemplate === "MULTI_POCKET") {
      const { currencies, ...wallet } = input;
      requireThat(new Set(currencies).size === currencies.length, "Duplicate wallet currency");
      requireThat(liquid || ["INVESTMENT", "RECEIVABLE"].includes(input.subtype), "Choose a financial wallet account");
      const rows = db.transaction(tx => {
        requireThat(!tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.walletGroup, wallet.walletGroup)).get(), "Wallet group already exists");
        return tx.insert(accounts).values(currencies.map(currency => ({ ...wallet, ...fields, currency }))).returning().all();
      }, { behavior: "immediate" });
      return c.json(rows, 201);
    }
    requireThat(input.cardTemplate !== "GLOBAL_CNY" || liquid, "Choose a CNY payment account");
    return c.json(db.insert(accounts).values({ ...input, ...fields }).returning().get(), 201);
  });
  app.patch("/api/accounts/:id", async c => {
    const input = z.strictObject({
      name: name.optional(),
      parentId: id.nullable().optional(),
      cardTemplate: z.enum(["SINGLE", "GLOBAL_CNY"]).optional(),
      fxMarkupBps: z.int().nonnegative().optional(),
      includeInLiquid: z.boolean().optional(),
      isArchived: z.boolean().optional(),
    }).parse(await body(c));
    const account = getAccount(db, c.req.param("id"));
    requireThat(Object.keys(input).length > 0, "Provide at least one account field");
    if (input.parentId !== undefined && input.parentId !== null) {
      requireThat(input.parentId !== account.id, "An account cannot be its own parent");
      const parent = getAccount(db, input.parentId);
      requireThat(
        parent.rootType === account.rootType && !parent.isArchived && !["FIXED_ORIG", "FIXED_DEPR"].includes(parent.subtype),
        "Invalid parent account",
      );
      requireThat(parent.parentId !== account.id, "Parent relationship cannot form a cycle");
    }
    if (input.includeInLiquid !== undefined) {
      requireThat(liquidTypes.includes(account.subtype) || !input.includeInLiquid,
        "Only cash, bank and credit accounts can be liquid");
    }
    if (input.isArchived !== undefined) {
      requireThat(!["OPENING_EQUITY", "DEPRECIATION_EXP", "DISPOSAL_PNL", "UNREALIZED_PNL", "FIXED_ORIG", "FIXED_DEPR"].includes(account.subtype),
        "The ledger manages archive status for system and fixed-asset accounts");
    }
    if (input.cardTemplate !== undefined || input.fxMarkupBps !== undefined) {
      requireThat(account.walletGroup === null && liquidTypes.includes(account.subtype),
        "Card settings require a payment account outside a wallet group");
    }
    if (input.cardTemplate === "GLOBAL_CNY") {
      requireThat(account.currency === "CNY", "Choose a CNY payment account");
    }
    const updated = db.update(accounts).set(input).where(eq(accounts.id, account.id)).returning().get();
    return c.json(updated);
  });
  app.delete("/api/accounts/:id", c => {
    const account = getAccount(db, c.req.param("id"));
    requireThat(
      !["OPENING_EQUITY", "DEPRECIATION_EXP", "DISPOSAL_PNL", "UNREALIZED_PNL", "FIXED_ORIG", "FIXED_DEPR"].includes(account.subtype),
      "System and fixed-asset accounts cannot be deleted",
    );
    const hasPostings = Boolean(db.select({ id: postings.id }).from(postings).where(eq(postings.accountId, account.id)).limit(1).get());
    requireThat(!hasPostings, "Account has ledger entries; archive it instead");
    const hasChildren = Boolean(db.select({ id: accounts.id }).from(accounts).where(eq(accounts.parentId, account.id)).limit(1).get());
    requireThat(!hasChildren, "Account has child accounts; reassign or remove them first");
    db.delete(accounts).where(eq(accounts.id, account.id)).run();
    return c.body(null, 204);
  });
  app.post("/api/seed", c => { seedDefaultAccounts(db); return c.json(listAccounts(db)); });
  app.get("/api/fx/rate", async c => {
    const input = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), date }).parse(c.req.query());
    return c.json(await resolveRate(db, input.currency, input.date));
  });
  // A failed post or replacement must roll back its staged FX table, too.
  async function writeIntent(intent: Intent, id?: string, reverseDisposal = false) {
    const { table } = await prepareIntent(db, intent);
    return db.transaction(tx => {
      if (table) cacheTable(tx, table);
      if (id === undefined) return postIntent(tx, intent);
      return replaceJournalEntry(tx, id, (inner, previous) => {
        if (previous.settlementStatus === "SETTLED" && previous.spentCurrency && "paymentAccountId" in intent &&
            intent.spentCurrency && intent.spentCurrency !== "CNY") {
          requireThat(intent.actualBaseAmountMinor !== undefined, "Include the actual CNY amount when editing a settled purchase");
        }
        return postIntent(inner, intent, id);
      }, reverseDisposal);
    }, { behavior: "immediate" });
  }
  app.post("/api/intents", async c => c.json(await writeIntent(intentSchema.parse(await body(c))), 201));
  app.post("/api/intents/guarded", async c => {
    const outcome = await postGuarded(db, await body(c), thresholdMinor);
    return c.json(outcome, outcome.posted ? 201 : 200);
  });
  app.get("/api/export", c => c.json(exportLedger(db)));
  app.post("/api/import", async c => {
    const payload = z.strictObject({
      confirm: z.literal(true),
      snapshot: backupSnapshotSchema,
    }).parse(await body(c));
    return c.json(restoreLedger(db, payload.snapshot));
  });
  app.get("/api/settings", c => c.json(getUserSettings(db)));
  app.patch("/api/settings", async c => {
    const patch = z.strictObject({
      monthlyBudgetMinor: z.int().nonnegative().optional(),
      defaultPaymentAccountId: z.string().optional(),
      defaultDepreciationMethod: z.enum(methods).optional(),
    }).parse(await body(c));
    return c.json(updateUserSettings(db, patch));
  });
  app.get("/api/entries", c => {
    const opts = entriesQuery.parse(c.req.query());
    return c.json(listEntries(db, opts));
  });
  app.get("/api/entries/:id", c => {
    const id = c.req.param("id");
    const result = db.transaction(tx => {
      const entry = tx.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
      if (!entry) throw new NotFound("Entry does not exist");
      return { ...entry, postings: tx.select().from(postings).where(eq(postings.entryId, id)).all() };
    });
    return c.json(result);
  });
  app.post("/api/entries/:id/settle", async c => {
    const { actualBaseAmountMinor } = z.strictObject({ actualBaseAmountMinor: z.int().positive() }).parse(await body(c));
    return c.json(settleEntry(db, c.req.param("id"), actualBaseAmountMinor));
  });
  app.patch("/api/entries/:id/budget", async c => {
    const { excludeFromBudget } = z.strictObject({ excludeFromBudget: z.boolean() }).parse(await body(c));
    return c.json(setEntryBudgetExclusion(db, c.req.param("id"), excludeFromBudget));
  });
  app.delete("/api/entries/:id", c => {
    deleteJournalEntry(db, c.req.param("id"), reversal.parse(c.req.query()).reverseDisposal === "true");
    return c.body(null, 204);
  });
  app.put("/api/entries/:id", async c => {
    const intent = intentSchema.parse(await body(c)), id = c.req.param("id");
    return c.json(await writeIntent(intent, id, reversal.parse(c.req.query()).reverseDisposal === "true"));
  });
  app.get("/api/assets", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    return c.json(listAssets(db, asOfDate));
  });
  app.post("/api/assets/:id/dispose", async c => {
    const intent = { ...z.strictObject(disposal).parse(await body(c)), type: "ASSET_DISPOSE" as const, assetId: c.req.param("id") };
    return c.json(await writeIntent(intent), 201);
  });
  app.post("/api/assets/run-depreciation", async c => {
    const { yearMonth, dryRun } = z.strictObject({ yearMonth: month, dryRun: z.boolean().optional() }).parse(await body(c));
    return c.json(processDepreciation(db, yearMonth, dryRun));
  });
  app.get("/api/reports/cashflow", c => {
    const { fromDate, toDate } = range.parse(c.req.query());
    return c.json(getCashflowReport(db, fromDate, toDate));
  });
  app.get("/api/reports/accrual", c => {
    const { fromDate, toDate } = range.parse(c.req.query());
    return c.json(getAccrualReport(db, fromDate, toDate));
  });
  app.get("/api/reports/balance-sheet", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date }).parse(c.req.query());
    return c.json(getBalanceSheet(db, asOfDate));
  });
  app.get("/api/reports/period", c => {
    const { fromDate, toDate } = range.parse(c.req.query());
    return c.json(getPeriodReport(db, fromDate, toDate));
  });
  app.all("/mcp", c => handleMcp(db, c.req.raw, thresholdMinor));
  app.all("/api/*", c => c.json({ error: "API route not found" }, 404));
  app.all("/mcp/*", c => c.notFound());
  const root = resolve(import.meta.dir, "../web/dist");
  const indexHtml = resolve(root, "index.html");
  app.get("*", serveStatic({ root, onFound: (_path, c) => {
    if (c.req.path.startsWith("/assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
  } }), (c, next) => /\.[^/]+$/.test(c.req.path) ? c.notFound() : next(),
    (c, next) => existsSync(indexHtml) ? next() : c.text("Web UI not built. Run `bun run build` and restart Topaz.", 503),
    serveStatic({ root, path: "index.html" }));
  return app;
}
