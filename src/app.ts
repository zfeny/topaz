import { version } from "../package.json";
import { resolve } from "node:path";
import { serveStatic } from "hono/bun";
import { eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { signSession, timingSafeMatch, verifySession } from "./auth";
import type { DB } from "./db";
import { accounts, journalEntries, postings, subtypes } from "./db/schema";
import { runMonthlyDepreciation } from "./engine/depreciation";
import { DomainError, getAccount, NotFound, requireThat } from "./engine/domain";
import { postIntent, settleEntry } from "./engine/intents";
import { deleteJournalEntry, replaceJournalEntry } from "./engine/ledger";
import { getAccrualReport, getBalanceSheet, getCashflowReport } from "./engine/reports";
import { liquidTypes, roots, seedDefaultAccounts } from "./engine/seed";

import { FxUnavailable, prepareIntent, resolveRate } from "./engine/fx";
import { intentSchema, date, month, id, name, disposal, range } from "./inputs";
import { listAccounts, listEntries, listAssets, bootstrap, exportLedger } from "./queries";
import { handleMcp } from "./mcp";

const reversal = z.strictObject({ reverseDisposal: z.enum(["true", "false"]).optional() });
async function body(c: Context) {
  requireThat(c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() === "application/json", "Expected application/json");
  try { return await c.req.json(); }
  catch (error) {
    if (error instanceof SyntaxError) throw new DomainError("Invalid JSON body");
    throw error;
  }
}
export function createApp(db: DB, options: { authToken?: string } = {}) {
  const app = new Hono();
  const authToken = options.authToken?.trim() || undefined;
  const isHttps = (c: Context) =>
    c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  const isAuthorized = (c: Context) => {
    if (!authToken) return true;
    const authHeader = c.req.header("Authorization");
    if (authHeader?.startsWith("Bearer ")) {
      return timingSafeMatch(authHeader.slice(7).trim(), authToken);
    }
    return verifySession(getCookie(c, "topaz_session"), authToken);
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
    const { token } = z.strictObject({ token: z.string().min(1) }).parse(await body(c));
    if (!timingSafeMatch(token, authToken)) return c.json({ error: "Invalid access token" }, 401);
    setCookie(c, "topaz_session", signSession(authToken), {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: 30 * 24 * 3600,
      secure: isHttps(c),
    });
    return c.json({ ok: true });
  });
  app.post("/api/auth/logout", c => {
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
    const currencyCode = z.string().regex(/^[A-Z]{3}$/);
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
      cardTemplate: z.enum(["SINGLE", "GLOBAL_CNY"]).optional(),
      fxMarkupBps: z.int().nonnegative().optional(),
      isArchived: z.boolean().optional(),
    }).parse(await body(c));
    const account = getAccount(db, c.req.param("id"));
    requireThat(Object.keys(input).length > 0, "Provide at least one account field");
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
  app.post("/api/seed", c => { seedDefaultAccounts(db); return c.json(listAccounts(db)); });
  app.get("/api/fx/rate", async c => {
    const input = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), date }).parse(c.req.query());
    return c.json(await resolveRate(db, input.currency, input.date));
  });
  app.post("/api/intents", async c => {
    const intent = intentSchema.parse(await body(c));
    await prepareIntent(db, intent);
    return c.json(postIntent(db, intent), 201);
  });
  app.get("/api/export", c => c.json(exportLedger(db)));
  app.get("/api/entries", c => {
    const opts = z.strictObject({ accountId: id.optional() }).parse(c.req.query());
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
  app.delete("/api/entries/:id", c => {
    deleteJournalEntry(db, c.req.param("id"), reversal.parse(c.req.query()).reverseDisposal === "true");
    return c.body(null, 204);
  });
  app.put("/api/entries/:id", async c => {
    const intent = intentSchema.parse(await body(c)), id = c.req.param("id");
    await prepareIntent(db, intent);
    return c.json(replaceJournalEntry(db, id, (tx, previous) => {
      if (previous.settlementStatus === "SETTLED" && previous.spentCurrency && "paymentAccountId" in intent &&
          intent.spentCurrency && intent.spentCurrency !== "CNY") {
        requireThat(intent.actualBaseAmountMinor !== undefined, "Include the actual CNY amount when editing a settled purchase");
      }
      return postIntent(tx, intent, id);
    }, reversal.parse(c.req.query()).reverseDisposal === "true"));
  });
  app.get("/api/assets", c => {
    const { asOfDate } = z.strictObject({ asOfDate: date.optional() }).parse(c.req.query());
    return c.json(listAssets(db, asOfDate));
  });
  app.post("/api/assets/:id/dispose", async c => {
    const intent = { ...z.strictObject(disposal).parse(await body(c)), type: "ASSET_DISPOSE" as const, assetId: c.req.param("id") };
    await prepareIntent(db, intent);
    return c.json(postIntent(db, intent), 201);
  });
  app.post("/api/assets/run-depreciation", async c => {
    const { yearMonth } = z.strictObject({ yearMonth: month }).parse(await body(c));
    return c.json({ entriesPosted: runMonthlyDepreciation(db, yearMonth) });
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
  app.all("/mcp", c => handleMcp(db, c.req.raw));
  app.all("/api/*", c => c.json({ error: "API route not found" }, 404));
  app.all("/mcp/*", c => c.notFound());
  const root = resolve(import.meta.dir, "../web/dist");
  app.get("*", serveStatic({ root, onFound: (_path, c) => {
    if (c.req.path.startsWith("/assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
  } }), (c, next) => /\.[^/]+$/.test(c.req.path) ? c.notFound() : next(),
    serveStatic({ root, path: "index.html" }));
  return app;
}
